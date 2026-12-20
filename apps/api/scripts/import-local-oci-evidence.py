"""Import read-only OCI observations into a local, whole-repository Assessment."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import tarfile
from pathlib import PurePosixPath
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid5, NAMESPACE_URL

import psycopg
from psycopg.types.json import Jsonb


def inspect_target(container: str, root: str, sample: str) -> dict:
    """Business purpose: Record packaged dependencies and notices from one image target.
    Business rules:
    - Read only regular files from a stopped container. Do not extract or execute image files.
    Execution flow:
    1. Stream the target archive and collect package manifests and named notices.
    2. Count matching package locations and link the sampled package to its direct notices.
    Failure cases:
    - Invalid targets, oversized inventories and failed archive streams raise.
    Side effects:
    - Reads Docker storage without starting the container.
    """
    path = PurePosixPath(root)
    if not path.is_absolute() or '..' in path.parts or len(path.parts) < 3:
        raise ValueError("Expected an absolute image target directory")
    notices, packages = {}, {}
    notice_pattern = re.compile(r"(^|[-_])(licen[cs]e|notice|copying|copyright)([._ -]|$)", re.I)
    with subprocess.Popen(["docker", "cp", f"{container}:{root}", "-"], stdout=subprocess.PIPE) as process:
        try:
            with tarfile.open(fileobj=process.stdout, mode="r|*") as archive:
                for index, member in enumerate(archive):
                    if index >= 100_000:
                        raise ValueError("Image target contains too many entries")
                    if not member.isfile():
                        continue
                    relative = PurePosixPath(member.name)
                    if relative.is_absolute() or ".." in relative.parts or relative.parts[0] != path.name:
                        raise ValueError("Unexpected archive path")
                    if notice_pattern.search(relative.name):
                        if len(notices) >= 2000 or member.size > 1_000_000:
                            raise ValueError("Image notice inventory exceeds its bounds")
                        notices[str(relative)] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
                    if relative.name != "package.json" or "node_modules" not in relative.parts:
                        continue
                    tail = str(relative.parent).rsplit("/node_modules/", 1)[-1]
                    if tail.count("/") != int(tail.startswith("@")):
                        continue
                    if member.size > 1_000_000 or len(packages) >= 5000:
                        raise ValueError("Image package inventory exceeds its bounds")
                    data = json.load(archive.extractfile(member))
                    packages[str(relative.parent)] = {k: data.get(k) for k in ("name", "version", "license")}
        except BaseException:
            process.terminate()
            raise
        if process.wait() != 0:
            raise ValueError("Cannot read image target")
    # A target can contain bundled code beyond the retained manifest inventory.
    package_notices = {str(PurePosixPath(n).parent) for n in notices}
    samples = [
        {**data, "path": folder, "directNotices": {n: h for n, h in notices.items()
                                                 if str(PurePosixPath(n).parent) == folder}}
        for folder, data in packages.items() if data["name"] == sample
    ]
    public_notices = {n: h for n, h in notices.items() if "/node_modules/" not in n}
    return {"target": root, "packageCount": len(packages),
            "packagesDeclaringLicense": sum(bool(p["license"]) for p in packages.values()),
            "packagesWithDirectNotice": sum(p in package_notices for p in packages),
            "noticeFileCount": len(notices), "publicNotices": public_notices, "sampledPackages": samples}


def main() -> None:
    """Business purpose: Register verified OCI observations for a local assessment.
    Business rules:
    - Require a digest-addressed image, commit and source labels matching the pinned single whole repository.
    - Inspect without executing image code. Limit the destination to the local development database.
    Execution flow:
    1. Verify the image reference and read the requested targets from a stopped container.
    2. Lock the case, check its snapshot and import an immutable, content-addressed evidence record.
    Failure cases:
    - Refuse pin mismatches, open audits, malformed targets and changed evidence records.
    Side effects:
    - Creates a temporary stopped Docker container and adds one local evidence record.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assessment", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--target", action="append", required=True)
    parser.add_argument("--sample-package", required=True)
    args = parser.parse_args()
    url = urlsplit(os.environ["DATABASE_URL"])
    if url.scheme not in ("postgresql", "postgres") or url.hostname != "127.0.0.1" or url.path != "/lcsp_dev":
        raise ValueError("Local lcsp_dev database required")
    dsn = urlunsplit(url._replace(query="", fragment=""))
    if not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]+@sha256:[a-f0-9]{64}", args.image):
        raise ValueError("Canonical digest reference required")
    if not re.fullmatch(r"[a-f0-9]{40}", args.commit) or not 1 <= len(args.target) <= 4:
        raise ValueError("Full Git commit and up to four inspection roots required")
    image, = json.loads(subprocess.check_output(["docker", "image", "inspect", args.image], timeout=20))
    labels = image["Config"]["Labels"] or {}
    digest = args.image.rsplit("@", 1)[1]
    if not any(ref.removeprefix("docker.io/") == args.image.removeprefix("docker.io/")
               for ref in image.get("RepoDigests", [])):
        raise ValueError("Image digest did not resolve to the requested repository")
    if labels.get("org.opencontainers.image.revision") != args.commit:
        raise ValueError("OCI revision does not match the expected commit")
    for assignment in image.get("Config", {}).get("Env") or []:
        if assignment.startswith("COMMIT_SHA=") and assignment != f"COMMIT_SHA={args.commit}":
            raise ValueError("Conflicting image commit metadata")
    container = subprocess.check_output(
        ["docker", "create", "--network", "none", image["Id"]], text=True, timeout=30
    ).strip()
    try:
        targets = [inspect_target(container, root, args.sample_package) for root in args.target]
    finally:
        subprocess.run(["docker", "rm", container], check=True, capture_output=True, timeout=30)
    with psycopg.connect(dsn) as db:
        row = db.execute(
            """SELECT c."repositoryCommit", s."repositoryFullName", s."sourcePathPrefix", s.id,
                      (SELECT count(*) FROM "AssessmentCaseRepository" p WHERE p."assessmentId"=c."assessmentId"),
                      (SELECT min(p."repositoryKey") FROM "AssessmentCaseRepository" p WHERE p."assessmentId"=c."assessmentId")
               FROM "AssessmentCase" c JOIN "RepositorySnapshot" s ON s.id=c."repositorySnapshotId"
               WHERE c."assessmentId"=%s AND s."assessmentId"=c."assessmentId" FOR UPDATE OF c""",
            (args.assessment,),
        ).fetchone()
        if (not row or row[0] != args.commit or row[2] is not None or row[4] > 1
                or labels.get("org.opencontainers.image.source") != f"https://github.com/{row[1]}"):
            raise ValueError("Image source and commit must match the single whole-repository assessment")
        if db.execute(
            """SELECT 1 FROM "AssessmentRuleAuditRequest" WHERE "assessmentId"=%s
               AND status IN ('QUEUED','RUNNING') LIMIT 1""", (args.assessment,),
        ).fetchone():
            raise ValueError("Import before starting the next audit")
        payload = {"image": args.image, "imageDigest": digest, "repositoryCommit": args.commit,
                   "snapshotId": row[3], "platform": f"{image['Os']}/{image['Architecture']}",
                   "observations": targets,
                   "scope": "Stopped image filesystem only. Counts exclude bundled code without retained manifests. A missing direct notice does not establish where other parties deliver notices."}
        raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        if len(raw.encode()) > 4500:
            raise ValueError("Observation is too large for the inline assessment receipt")
        content_hash = "sha256:" + hashlib.sha256(raw.encode()).hexdigest()
        evidence_id = uuid5(NAMESPACE_URL, f"{args.assessment}:OCI_ARTIFACT:{content_hash}")
        # Exact replay returns the existing evidence. It cannot revive an invalidated record.
        db.execute(
            """INSERT INTO "AssessmentEvidence" ("evidenceId","assessmentId",type,"repositoryCommit",
                   "repositoryKey","contentSha256",payload) VALUES (%s,%s,'OCI_ARTIFACT',%s,%s,%s,%s)
               ON CONFLICT ("evidenceId") DO NOTHING""",
            (evidence_id, args.assessment, args.commit, row[5], content_hash, Jsonb(payload)),
        )
        stored = db.execute(
            """SELECT state,"contentSha256",payload FROM "AssessmentEvidence" WHERE "evidenceId"=%s
               AND "assessmentId"=%s""", (evidence_id, args.assessment),
        ).fetchone()
        if stored != ("ACCEPTED", content_hash, payload):
            raise ValueError("Evidence identity cannot be replayed")
        print(json.dumps({"evidenceId": str(evidence_id), "contentSha256": content_hash, **payload}))


if __name__ == "__main__":
    main()
