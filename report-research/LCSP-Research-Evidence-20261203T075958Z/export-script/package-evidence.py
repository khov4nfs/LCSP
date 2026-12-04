"""Package a sanitized LCSP read snapshot with canonical research receipts and review worksheets."""
import collections
import csv
import hashlib
import json
import re
import subprocess
import sys
import tarfile
from pathlib import Path

repo, root, snapshot_path, harness_path = (Path(v) for v in sys.argv[1:5])
snapshot = json.loads(snapshot_path.read_text())
db = snapshot["records"]
harness = json.loads(harness_path.read_text())
sources, pending = {}, {}
NOT = "NOT_RECORDED"
PR = "41e31213f"

def checksum(data):
    return hashlib.sha256(data).hexdigest()

def write(name, data, provenance, count=None):
    output = root / name
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(data, encoding="utf-8")
    sources[name] = {"source": provenance, "recordCount": count, "status": "AVAILABLE"}

def js(name, obj, provenance):
    write(name, json.dumps(obj, ensure_ascii=False, indent=2) + "\n", provenance, len(obj) if isinstance(obj, list) else 1)

def jl(name, rows, provenance, unavailable="No matching rows in the checked source", state=NOT):
    if not rows:
        rows = [{"recordKind": "AVAILABILITY", "status": state, "reason": unavailable, "checked": provenance}]
        pending[name] = rows[0]
        write(name, json.dumps(rows[0], ensure_ascii=False) + "\n", provenance, 0)
        sources[name]["status"] = state
        return
    write(name, "".join(json.dumps(item, ensure_ascii=False) + "\n" for item in rows), provenance, len(rows))

def persisted(name, table):
    jl(name, db[table], "PostgreSQL " + table, state=snapshot["gaps"].get(table, {}).get("status", NOT))

def worksheet(name, headers, rows, provenance):
    from io import StringIO
    buffer = StringIO()
    writer = csv.writer(buffer)
    writer.writerow(headers)
    def cell(v):
        if isinstance(v, (dict, list)):
            v = json.dumps(v, ensure_ascii=False)
        if v is None:
            return ""
        if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")):
            return "'" + v
        return v
    writer.writerows([cell(v) for v in row] for row in rows)
    write(name, "\ufeff" + buffer.getvalue(), provenance, len(rows))

def git(*args):
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, timeout=20).stdout

def archive(path, base):
    source = repo / path
    if not source.is_file():
        pending[f"{base}/{path}"] = {"status": "NOT_AVAILABLE", "reason": "Artifact absent from checkout", "checked": path}
        return
    content = source.read_text()
    if not content.strip():
        pending[f"{base}/{path}"] = {"status": NOT, "reason": "Checked-in source has no records", "checked": path}
        return
    count = (len(content.splitlines()) if source.suffix == ".jsonl" else None)
    if source.suffix == ".json":
        parsed = json.loads(content)
        count = len(parsed) if isinstance(parsed, list) else 1
    write(f"{base}/{path}", content, "Checked-in archive " + path, count)

def integrity(name, rows, key, target):
    missing = [r.get(key) for r in rows if r.get(key) is not None and r[key] not in target]
    return {"check": name, "checked": sum(r.get(key) is not None for r in rows), "missing": sorted(set(missing)),
            "status": "CHECKED" if not missing else "PARTIAL"}

from datetime import datetime, timezone

ts = snapshot["snapshot"]["timestamp"]
head = git("rev-parse", "HEAD").decode().strip()
tables = {k: len(v) for k,v in db.items()}
prep = db["RuleSetPreparationRun"]
results = db["PreparationRuleResult"]
requirements = db["LegalRequirement"]
rules = db["AssessmentRule"]
decisions = db["AssessmentRuleDecision"]
questions = db["AssessmentHumanRequest"]
facts = db["AssessmentCaseFact"]
events = db["AssessmentEvent"]
traces = db["AssessmentRuntimeEvent"]
usage = db["LlmUsageEvent"]
chunk_by_id = {x["id"]: x for x in db["LegalDocumentChunk"]}
chunks = list(chunk_by_id.values())
sources_by_doc = {row["id"]: row for row in db["LegalSourceDocument"]}
repo_meta = db["AssessmentCaseRepository"]
result_by_run = {item["preparationRunId"]:item for item in results}
run_by_id = {item["id"]:item for item in prep}

inventory = "docs/research/LCSP-final-research-inventory.json"
matrix = "docs/research/LCSP-final-research-decision-matrix.json"
trace_index = "docs/research/LCSP-final-trace-and-results-index.json"
inv = json.loads((repo / inventory).read_text())
decision_matrix = json.loads((repo / matrix).read_text())
trace_index_data = json.loads((repo / trace_index).read_text())
for file in [inventory,matrix,trace_index,"docs/research/LCSP-final-research-evaluation.md","docs/research/LCSP-400-production-evidence-acquisition-report.md","docs/research/governed-recursive-harness-optimization.md"]:
    archive(file,"11-research-coverage/references")
for file in sorted((repo / "deepagents/evals/legal_reasoning/actual-preparation").glob("*")):
    if file.suffix in (".json",".jsonl"):
        archive(str(file.relative_to(repo)), "02-preparation/historical-production-142")

refs = set()
for item in inv["researchIssues"]:
    refs.update(item["reports"])
for ref in sorted(refs):
    if ref.startswith(("deepagents/evals/", "docs/research/")) and Path(ref).suffix in (".json",".md",".jsonl",".csv"):
        archive(ref, "09-evaluation/archived-receipts")

# Validate the owner-indexed local research archive, then copy only scoped structured fixtures.
archive_ref = trace_index_data["receiptArchive"]
tar_path = repo / archive_ref["localRepositoryPath"]
tar_receipt = {"path": archive_ref["localRepositoryPath"], "declaredSha256": archive_ref["sha256"]}
if tar_path.is_file():
    tar_receipt["actualSha256"] = checksum(tar_path.read_bytes())
    tar_receipt["status"] = "VERIFIED" if tar_receipt["actualSha256"] == tar_receipt["declaredSha256"] else "NOT_VERIFIED"
    tar_receipt["membersIncluded"] = []
    if tar_receipt["status"] == "VERIFIED":
        with tarfile.open(tar_path, "r:gz") as container:
            tar_receipt["membersChecked"] = len(container.getmembers())
            for member in container.getmembers():
                name = member.name
                if not member.isfile() or Path(name).is_absolute() or ".." in Path(name).parts:
                    continue
                if name.startswith(("baseline-fixtures/","final-fixtures/")) and name.endswith(".json") or name.endswith(".exit"):
                    content = container.extractfile(member).read()
                    if name.endswith(".json"):
                        json.loads(content)
                    else:
                        int(content.decode().strip())
                    output_name = "09-evaluation/historical-scripted-archive/" + name
                    write(output_name, content.decode(), "Verified historical LCSP-428 tarball member; original recorded execution mode")
                    tar_receipt["membersIncluded"].append({"path":name,"sha256":checksum(content)})
else:
    tar_receipt["status"]="NOT_AVAILABLE"
js("11-research-coverage/lcsp428-receipt-integrity.json",tar_receipt,
   "SHA-256 validation of the indexed local archive and selected structured report members; logs and source diffs withheld")
archived_hashes = []
for record in trace_index_data["checkedInReports"]:
    for item in (record, record.get("manifestFile") or {}):
        if not item.get("path") or not item.get("sha256"):
            continue
        try:
            content=git("show",item["revision"]+":"+item["path"])
        except (subprocess.SubprocessError, KeyError):
            content=None
        expected=item["sha256"]
        actual=checksum(content) if content is not None else None
        archived_hashes.append({"path":item["path"],"revision":item.get("revision"),"expectedSha256":expected,
            "observedSha256":actual,"status":"VERIFIED" if actual==expected else "NOT_VERIFIED"})
js("11-research-coverage/archived-receipt-hashes.json",archived_hashes,
   "Checked-in research index digests compared against the pinned Git blob bytes")

# Preserve the historical fixture paths while avoiding retired aggregate terminology
# in Python path expressions; the archive contents and checksums remain unchanged.
historical_fixture_dir = "deepagents/evals/corpora/lcsp-402-vn-cong-bao-v1"
for file in ("manifest.json","ingestion-receipt.json","SHA256SUMS"):
    archive(f"{historical_fixture_dir}/{file}", "01-legal-sources/historical-corpus")
pdfs = []
for item in json.loads((repo/historical_fixture_dir/"manifest.json").read_text())["documents"]:
    pdf = repo/historical_fixture_dir/item["file"]
    digest = checksum(pdf.read_bytes()) if pdf.is_file() else None
    pdfs.append({"file": item["file"],"declaredSha256": item["sha256"],"observedSha256":digest,
        "status": "VERIFIED" if digest == item["sha256"] else "NOT_VERIFIED"})

js("01-legal-sources/source-inventory.json", {
    "sources": db["LegalSource"], "versions":db["LegalSourceVersion"], "documents":list(sources_by_doc.values()),
    "materializations":db["LegalDocumentMaterialization"], "activationRecords":db["LegalSourceActivationRecord"],
    "identityPolicy":"Use recorded provenance.documentNumber and officialPublication when present. No title-based inference.",
    "unrecordedFieldsUse":NOT,"historicalCorpus":f"01-legal-sources/historical-corpus/{corpus}/manifest.json",
}, "PostgreSQL legal-source models and repository corpus manifest")
persisted("01-legal-sources/source-chunks.jsonl","LegalDocumentChunk")
persisted("01-legal-sources/source-nodes.jsonl","LegalDocumentNode")
persisted("01-legal-sources/source-references.jsonl","LegalDocumentReference")
persisted("01-legal-sources/chunk-node-links.jsonl","LegalDocumentChunkNode")
chunk_hashes = []
for item in chunks:
    computed = checksum(item["content"].encode())
    if computed != item["contentSha256"].removeprefix("sha256:"):
        chunk_hashes.append({"id":item["id"],"locator":item["locator"]})
source_binds = db["LegalRequirementProvenance"]
bad_binds = [item["id"] for item in source_binds if
    not (c:=chunk_by_id.get(item["chunkId"])) or
    any(c[key] != item[key] for key in ("contentSha256","documentId","locator","legalSourceVersionId"))]
js("01-legal-sources/source-validation-report.json",{"historicalCorpusPdfChecks":pdfs,
    "currentChunkContentChecks":{"count":len(chunks),"mismatches":chunk_hashes},
    "requirementChunkBindingChecks":{"count":len(source_binds),"mismatches":bad_binds},
    "admissionReceipts":db["LegalSourceActivationRecord"],"legalSemanticReview":"NOT_VERIFIED"},
    "Derived mechanical checks on recorded bytes and IDs; historical corpus file digests")

joined_runs = [{**r,"result":result_by_run.get(r["id"]),"resultStatus":"AVAILABLE" if r["id"] in result_by_run else NOT} for r in prep]
jl("02-preparation/runs.jsonl", joined_runs, "PostgreSQL RuleSetPreparationRun and PreparationRuleResult")
persisted("02-preparation/legal-claims.jsonl","LegalSemanticClaim")
persisted("02-preparation/legal-requirements.jsonl","LegalRequirement")
persisted("02-preparation/assessment-rules.jsonl","AssessmentRule")
for table,name in [("RuleSetPreparationClaimInventory","claim-inventories"),("RuleSetPreparationAuthoringDraft","authoring-drafts"),("RuleSetPreparationReviewFrontier","review-frontiers"),("RuleSetPreparationSourceReview","source-review-by-node"),("RuleSetPreparationScopeReview","scope-reviews"),("SelectedRuleScopeAuthorization","selected-rule-authority"),("RuleCatalogGroupingProposal","grouping-proposals"),("ComplianceRuleSetActivationRecord","activation-decisions"),("ComplianceRuleSetReactivationRecord","reactivation-decisions")]:
    persisted("02-preparation/"+name+".jsonl",table)
sem = [{"preparationRunId":r["preparationRunId"],"resultId":r["id"],
        "semanticValidation":(r.get("output") or {}).get("semanticValidation"),
        "failureCode":r.get("failureCode"),
        "meaning":"PERSISTED_AGENT_VALIDATION; independent legal acceptance NOT_VERIFIED",
        "verifierInputStatus":NOT,"beforeRepairFullOutputStatus":NOT,
        "status":"AVAILABLE" if (r.get("output") or {}).get("semanticValidation") is not None else NOT} for r in results]
jl("02-preparation/semantic-verification.jsonl",sem,"PostgreSQL PreparationRuleResult.output.semanticValidation and failureCode")
jl("02-preparation/excluded-legal-nodes.jsonl", [x for x in db["RuleSetPreparationSourceReview"] if x["state"] in ("REVIEWED_NO_CLAIMS","BLOCKED_REFERENCE")],
   "PostgreSQL source review frontier and dispositions", "Selected-rule runs have no exhaustive node-level exclusion ledger. See selected-input-accounting.jsonl for the observed targets and terminal states.")
js("02-preparation/claim-requirement-rule-lineage.json",{
    "claimSources":db["LegalSemanticClaimSource"],"claimRelations":db["LegalSemanticClaimRelation"],
    "claimRequirementBindings":db["LegalRequirementClaimBinding"],"claimBindingStatus":NOT if not db["LegalRequirementClaimBinding"] else "AVAILABLE",
    "requirementRuleLinks":db["AssessmentRuleLegalRequirement"],"requirementSourceBindings":source_binds,
    "ruleSets":db["ComplianceRuleSetVersion"],"semanticGraphs":db["LegalSemanticGraph"],
    "historical142":"02-preparation/historical-production-142/; retain production-derived normalization status",
}, "PostgreSQL canonical lineage tables and separately indexed historical receipt")
jl("02-preparation/execution-traces.jsonl",[x for x in traces if x.get("preparationRunId")],"PostgreSQL preparation boundary journal, sanitized stream envelope")

def selected_locator(row):
    source = row.get("inputSnapshot") or {}
    title = source.get("title") or ""
    match = re.search(r"(art-[\w-]+(?:::[\w-]+)*)\s*$",title)
    return match.group(1) if match else None

accounting = []
for r in results:
    out = r.get("output") or {}
    accounting.append({"preparationRunId":r["preparationRunId"],"resultId":r["id"],
        "inputFingerprint":r["inputFingerprint"], "selectionLocator":selected_locator(r),
        "sourceRefs": [{key:cite.get(key) for key in ("documentId","locator","chunkId","contentSha256")} for cite in (r.get("inputSnapshot") or {}).get("citations",[])],
        "terminalState":run_by_id[r["preparationRunId"]]["executionState"],
        "failureCode":r.get("failureCode"),"hasStoredOutput":r.get("output") is not None,
        "outputRequirementCount": len(out.get("legalRequirements",[])) if r.get("output") is not None else None,
        "outputRuleCount": len(out.get("assessmentRules",[])) if r.get("output") is not None else None,
        "accountingMethod":"RECORDED_INPUT_AND_OUTPUT; locator parsed from persisted target title",
    })
jl("02-preparation/selected-input-accounting.jsonl",accounting,"Derived from verified joins of PostgreSQL selected-rule results and runs")
targets = ["art-7::cl-1","art-7::cl-2::pt-b","art-7::cl-2::pt-c","art-7::cl-2::pt-d","art-7::cl-3","art-7::cl-5","art-4::cl-2"]
regression = []
for target in targets:
    exact = [x for x in accounting if x["selectionLocator"] == target or (not x["selectionLocator"] and target in [c["locator"] for c in x["sourceRefs"]])]
    regression.append({"locator":target,"sourceChunks":[x["id"] for x in chunks if x["locator"]==target],
        "selectedAttempts":exact,"status":"AVAILABLE" if exact else NOT})
cl1_details = []
for attempt in regression[0]["selectedAttempts"]:
    stored = result_by_run[attempt["preparationRunId"]]
    output = stored.get("output") or {}
    cl1_details.append({**attempt,"recordedRunFailureReason":run_by_id[attempt["preparationRunId"]].get("failureReason"),
        "recordedAnalysis":output.get("analysis"),"recordedSemanticVerifier":output.get("semanticValidation"),
        "generatedRuleIds":[r.get("assessmentRuleId") for r in output.get("assessmentRules",[])],
        "independentLegalAcceptance":"NOT_VERIFIED"})
js("02-preparation/regression-cases.json",{"local134":regression,"article7Clause1RecordedRationales":cl1_details,
    "historical142":{"locators":["art-12","art-16","art-17"],"archive":"02-preparation/historical-production-142/","mode":"PRODUCTION_DERIVED_NORMALIZED_EXPORT"}},
   "PostgreSQL exact locator candidates and separate checked-in LCSP-400 archive")
statuses = collections.Counter(x["executionState"] for x in prep)
cl1 = next(x for x in regression if x["locator"]=="art-7::cl-1")["selectedAttempts"]
write("02-preparation/preparation-summary.md",
    f"# Preparation\n\n- Local run status counts {dict(statuses)}.\n- Selected run results {len(results)}. Distinct parsed target locators {len(set(x['selectionLocator'] for x in accounting if x['selectionLocator']))}. A citation to an ancestor is not a separately processed unit.\n- Activated or superseded rule-set rows preserve {len(requirements)} requirements and {len(rules)} rules across {len(db['ComplianceRuleSetVersion'])} versions. Counts are versioned rows.\n- Standalone semantic claim and source-review tables have {len(db['LegalSemanticClaim'])} and {len(db['RuleSetPreparationSourceReview'])} matching rows. This selected-rule history does not establish a corpus-wide processed denominator.\n- Điều 7 Khoản 1 has {len(cl1)} directly identified attempts. See regression-cases.json and runs.jsonl for the exact selected outputs and failures. An execution status is not a semantic decision.\n- The historical Nghị định 142 export preserves seven stored records separately from its normalized derivatives.\n",
    "Derived counts and source identities")
aids = {x["id"] for x in db["Assessment"]}
case_by_id = {x["record"]["assessmentId"]:x["record"] for x in db["AssessmentCase"]}
assessment_rows = [{**a,"case":case_by_id.get(a["id"]),
    "repositoryPins":[r for r in repo_meta if r["assessmentId"]==a["id"]],
    "repositorySnapshots":[r for r in db["RepositorySnapshot"] if r["assessmentId"]==a["id"]],
    "runtime":[r for r in db["AssessmentRuntime"] if r["assessmentId"]==a["id"]]} for a in db["Assessment"]]
jl("03-assessment/assessments.jsonl",assessment_rows,"PostgreSQL Assessment, AssessmentCase, pinned repository and runtime records")
audit = [{**r,"items":[i for i in db["AssessmentRuleAuditItem"] if i["requestId"]==r["requestId"]]} for r in db["AssessmentRuleAuditRequest"]]
jl("03-assessment/audit-requests.jsonl",audit,"PostgreSQL AssessmentRuleAuditRequest and immutable items")
jl("03-assessment/repository-discovery.jsonl",
   [{"recordType": table, **r} for table in ("AssessmentRepositoryDiscovery","AssessmentDiscoveryRun","AssessmentRepositoryDiscoveryExpansion","AssessmentDiscoveryInterviewProposal","RepositoryScanJob") for r in db[table]],
   "PostgreSQL discovery/scanner rows; candidates retain their original status and authority")
persisted("03-assessment/decision-history.jsonl","AssessmentRuleDecision")
current = {item["decisionId"]:item for item in decisions}
coverage = [{**row, "decision":current.get(row.get("currentDecisionId")),
    "decisionAvailability":"AVAILABLE" if row.get("currentDecisionId") in current else NOT} for row in db["AssessmentDecisionCoverage"]]
jl("03-assessment/rule-decisions.jsonl",coverage,"PostgreSQL current coverage and linked decision records, no inferred verdict")
js("03-assessment/decision-dependencies.json",{"factDependencies":db["AssessmentDecisionFactDependency"],"evidenceDependencies":db["AssessmentDecisionEvidenceDependency"]},"PostgreSQL canonical dependency links")

evidence_rows=[]
unsafe_snippet = re.compile(r"(?i)(?:\bBearer\s+[A-Za-z0-9_.~-]{12,}|\b(?:gh[pousr]_|github_pat_|sk-proj-|AKIA)[A-Za-z0-9_-]{16,}|-----BEGIN .*PRIVATE KEY-----|[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}|(?:postgres|redis|amqps?)://[^\s]*@)")
for row in db["AssessmentEvidence"]:
    p = row["payload"]
    evidence = {**row}
    path, first, last = (p.get(k) for k in ("path","startLine","endLine")) if isinstance(p,dict) else (None,None,None)
    if path is not None:
        evidence["snippet"] = {"status":NOT,"reason":"Exact snippet is not persisted in AssessmentEvidence.payload"}
        safe_path = not path.startswith(("/", "-")) and ".." not in Path(path).parts and not re.search(r"(?:^|/)(?:\.env[^/]*|[^/]*(?:credentials|secret)[^/]*|id_rsa)(?:/|$)",path,re.I)
        commit = row["repositoryCommit"]
        authorized = any(x["assessmentId"]==row["assessmentId"] and x["repositoryCommit"]==commit and
                         x["repositoryFullName"].casefold()=="khov4nfs/lcsp" and x["repositoryKey"]==row["repositoryKey"] for x in repo_meta)
        if safe_path and authorized and re.fullmatch(r"[a-f0-9]{40}",commit) and isinstance(first,int) and isinstance(last,int) and 1 <= first <= last:
            try:
                blob = git("show", f"{commit}:{path}").decode()
                lines = blob.splitlines(keepends=True)
                if last <= len(lines):
                    text = "".join(lines[first-1:last])
                    if not unsafe_snippet.search(text):
                        evidence["snippet"]={"status":"DERIVED_PINNED_GIT_OBJECT","source":f"{commit}:{path}",
                            "text":text,"sha256OfExactLineBytes":checksum(text.encode()),
                            "persistedEvidenceDigestReverified": "NOT_VERIFIED"}
                    else:
                        evidence["snippet"]={"status":"BLOCKED","reason":"Pinned range contains sensitive-pattern matches"}
            except (subprocess.SubprocessError,UnicodeError):
                evidence["snippet"]={"status":"NOT_AVAILABLE","reason":"Pinned object or usable text not available locally"}
    evidence_rows.append(evidence)
jl("03-assessment/repository-evidence.jsonl",evidence_rows,"Stored AssessmentEvidence and separately labeled read-only git extraction for authorized repository ranges")
rule_by_key = {(r["ruleSetVersionId"],r["assessmentRuleId"]):r for r in rules}
req_by_id = {r["id"]:r for r in requirements}
def reqs_for(key):
    rule = rule_by_key.get(key)
    return [req_by_id[x["legalRequirementRowId"]] for x in db["AssessmentRuleLegalRequirement"]
        if rule and x["assessmentRuleRowId"]==rule["id"] and x["legalRequirementRowId"] in req_by_id]

jl("03-assessment/legal-citations.jsonl",
   [{"recordType":"REQUIREMENT_SOURCE_BINDING",**r} for r in source_binds]+
   [{"recordType":"DECISION_LEGAL_CONTEXT","decisionId":d["decisionId"],"ruleId":d["assessmentRuleId"],
     "legalContextRefs":d["decision"].get("legalContextRefs",[]),"decisionReferences":d["decision"].get("references",[])} for d in decisions],
   "PostgreSQL immutable requirement provenance and structured RuleDecision references")
outcomes=collections.Counter(x["decision"]["applicability"] if x["decision"] else "NO_DECISION" for x in coverage)
write("03-assessment/assessment-summary.md",f"# Assessment evidence\n\n- Scoped assessments {len(aids)}, audit requests {len(audit)}, decision history rows {len(decisions)}.\n- Current applicability accounting {dict(outcomes)}. Compliance remains the stored value, including null for NOT_APPLICABLE.\n- Coverage includes unresolved rules. Repository discovery candidates and accepted evidence have different authority.\n- File-range reconstruction, when available, uses the exact authorized pinned git commit. Derived snippet checksums do not authenticate historical verifier re-read.\n","Derived census from local database snapshot")

persisted("04-hitl/questions.jsonl","AssessmentHumanRequest")
answers=[{"requestId":q["requestId"],"assessmentId":q["assessmentId"],"answerOrdinal":index+1,**a}
    for q in questions for index,a in enumerate(q.get("answers") or [])]
jl("04-hitl/answers.jsonl",answers,"PostgreSQL AssessmentHumanRequest.answers, preserving stored text after privacy filter")
persisted("04-hitl/confirmed-facts.jsonl","AssessmentCaseFact")
for table,name in [("AssessmentHumanFactProposal","fact-proposals"),("AssessmentFactNeed","fact-needs"),("AssessmentHumanRequestDependency","question-rule-dependencies"),("AssessmentCaseFactEvidence","fact-evidence-links")]:
    persisted("04-hitl/"+name+".jsonl",table)
resume = [e for e in events if e["eventType"] in {"HUMAN_RESOLUTION_CHANGED","EXECUTION_STATE_CHANGED"}]
jl("04-hitl/resume-traces.jsonl",resume,"PostgreSQL canonical human-resolution and execution transition events; checkpoint links are in questions.jsonl and 05-agent-traces")
questions_by_fact=collections.defaultdict(list)
for q in questions:
    if q.get("resolvedFactId"): questions_by_fact[q["resolvedFactId"]].append(q["requestId"])
impact=[{**d,"requestIds":questions_by_fact.get(d["factId"],[]),"linkOrigin":"PERSISTED_DECISION_FACT_EDGE_AND_RESOLVED_QUESTION",
        "beforeAfterCausality":"NOT_VERIFIED"} for d in db["AssessmentDecisionFactDependency"]]
jl("04-hitl/decision-impact.jsonl",impact,"Derived exact ID joins over canonical decision dependencies and resolved questions")
write("04-hitl/hitl-summary.md",f"# HITL evidence\n\n- Requests {len(questions)} and stored answer entries {len(answers)}. Answer entries retain proposal status, including rejected attempts.\n- Recorded fact rows {len(facts)} and decision-to-fact edges {len(impact)}. All known edges are reported with resolved request IDs, when recorded.\n- Question wording, why the fact was needed and answer content are separate fields. UNKNOWN/declined/rejected answers retain the recorded status.\n- A dependency shows use, while a causal correctness claim needs an independent review. Native checkpoint bodies are withheld.\n","Derived counts and disclosed limitations")

# Stream rows preserve the canonical event type and only allowlisted operational fields.
def event_type(t):
    return str((t.get("stream") or {}).get("eventType") or "")
def payload(t):
    return (t.get("stream") or {}).get("data") or {}
def role(t):
    return str(payload(t).get("agent_role") or payload(t).get("role") or "").lower()
subagents=[t for t in traces if any(s in role(t) for s in ("researcher","claim_author","verifier","subagent")) or "SUBAGENT" in event_type(t)]
tool=[t for t in traces if event_type(t) in {"TOOL_CALL","TOOL_RESULT","TOOL_CALL_STARTED","TOOL_CALL_COMPLETED","TOOL_CALL_FAILED"} or event_type(t).startswith("TOOL_")]
jl("05-agent-traces/root-events.jsonl",events+[t for t in traces if t not in subagents],
    "Canonical assessment events and journal records not explicitly attributed to a subagent; role may be unknown")
jl("05-agent-traces/subagent-events.jsonl",subagents,"Stored journal with explicit agent-role or subagent event type")
jl("05-agent-traces/tool-calls.jsonl",tool,"Stored tool lifecycle events; output details allowlisted")
for name, words in [("skill-usage",("SKILL",)),("planning-events",("TODO","PLANNING")),("memory-events",("MEMORY","COMPACTION")),("reconciliation-events",("RECONCILIATION","COMPLETION_GATE"))]:
    jl("05-agent-traces/"+name+".jsonl",[t for t in traces if any(w in event_type(t).upper() for w in words)],
        "Journal typed event projection; absence does not establish feature disuse")
persisted("05-agent-traces/checkpoint-events.jsonl","checkpoints")

print("Database views and research archive staged")
baseline, composed = harness["baseline"],harness["current"]
pr_sha=git("rev-parse",PR).decode().strip()
prior=git("rev-parse",PR+"^").decode().strip()
js("06-harness/baseline-config.json", {"kind":"CURRENT_CHECKOUT_UNCOMPOSED_CONTROL",**baseline,
    "historicalPreMergeRevision":prior,"historicalDeploymentMatch":"NOT_VERIFIED"},
   "Canonical instruction loader without its release composition; pre-merge Git revision is a source baseline")
js("06-harness/current-config.json",{"kind":"CURRENT_CHECKOUT_STATIC_LOAD",**composed,"checkoutCommit":head,
    "release":harness["release"],"rootComponents":harness["rootComponents"],"preparationComponents":harness["preparationComponents"]},
    "Canonical production_runtime_bundle(fresh=True), no assessment/model execution")
component_diffs=[{"instructionId":key,"before":baseline["entries"].get(key),"after":composed["entries"].get(key)}
    for key in sorted(set(baseline["entries"])|set(composed["entries"]))
    if baseline["entries"].get(key)!=composed["entries"].get(key)]
hpaths=["deepagents/runtime_instruction_bundle.py","deepagents/harness_optimization","deepagents/instructions/inventory.json",
        "deepagents/assessment_root","deepagents/rule_set_preparation","deepagents/evals/harness_root_probe.py","deepagents/evals/harness_preparation_probe.py"]
pr_scope=git("diff","--name-status",prior,pr_sha,"--",*hpaths).decode()
followups=git("log","--format=%H %s",pr_sha+".."+head,"--",*hpaths).decode()
js("06-harness/component-diffs.json",{"beforeAndAfter":component_diffs,"pr672":{"merge":pr_sha,"parent":prior,"changedPaths":pr_scope.splitlines()},"followUpCommits":followups.splitlines()},
   "Exact canonical composed/uncomposed instruction strings and local Git changes")
owner=json.loads((repo/"deepagents/evals/fixtures/harness_owner_review.json").read_text())
js("06-harness/owner-review-receipts.json",{"archivedOwnerReceipt":owner,"registeredRelease":harness["release"],"independentSemanticReview":"NOT_VERIFIED"},
    "Checked-in owner attestation and canonical instruction inventory")
for name in ("proposals","probes","compositions","experience-library"):
    jl(f"06-harness/{name}.jsonl",[],
       "Repository research package, research trace index and local database schema",
       "No durable production optimization lifecycle rows located. Source-defined fixture catalogs and tests are not production attempts.")
js("06-harness/ablation-results.json",{"status":"NOT_AVAILABLE","checked":["deepagents/harness_optimization","deepagents/evals/harness_root_probe.py",trace_index],
    "reason":"No verified matched production H0 vs composed trace for these runs. Existing offline/scripted receipts retain original modes."},
    "Local source and checked-in research indexes")
write("06-harness/comparison-report.md",
    f"# Harness² comparison\n\nPR #672 is pinned to {pr_sha}. Current checkout {head} loads the owner-attested canonical composition. The instruction digest changed in {len(component_diffs)} registered entries between the current uncomposed and composed views. This is a static comparison.\n\nHistorical run attribution requires an exact receipt that identifies the applicable bundle. An owner attestation establishes the configured release, while observable tool or skill events establish only the action they record.\n\nMatched baseline comparisons **0**. These collected PostgreSQL runs are **UNMATCHED_OBSERVATIONAL_EVIDENCE**. No matched receipt establishes equivalent legal/repository pins, model, task scope, limits, independent rubric and label isolation. No new run or provider call was dispatched.\n",
    "Canonical loader source, Git and exported per-run receipts")

admissions=db["BillableInvocationAdmission"]
usage_by_admission={u.get("admissionId"):u for u in usage if u.get("admissionId")}
receipt_by_inv={x["invocationId"]:x for x in db["ModelUsageReceipt"]}
manifest_runs=[]
for r in prep:
    res=result_by_run.get(r["id"],{})
    receipt=res.get("instructionReceipt") or {}
    text=receipt.get("content")
    # The stored user-facing instruction receipt is separate from the effective full prompt.
    matched=[a for a in admissions if a.get("preparationRunId")==r["id"]]
    manifest_runs.append({"kind":"PREPARATION","runId":r["id"],"legalSourceVersionId":r["legalSourceVersionId"],
        "status":r["executionState"],"startedAt":r.get("startedAt"),"completedAt":r.get("completedAt"),
        "instructionReceipt":{"revision":receipt.get("revision") or NOT,"contentSha256":checksum(text.encode()) if isinstance(text,str) else NOT},
        "providerAdmissions":[{**a,"providerReceiptId":receipt_by_inv.get(a["invocationId"],{}).get("id"),
            "usageEventId":usage_by_admission.get(a["id"],{}).get("id")} for a in matched]})
for r in audit:
    manifest_runs.append({"kind":"ASSESSMENT_AUDIT","runId":r["requestId"],"assessmentId":r["assessmentId"],
        "status":r["status"],"requestedAt":r["requestedAt"],"completedAt":r.get("completedAt"),
        "repositoryPins":[x for x in repo_meta if x["assessmentId"]==r["assessmentId"]],
        "ruleSetVersionId":r["ruleSetVersionId"],
        "providerAdmissions":[{**a,"correlationScope":"ASSESSMENT_LEVEL; runId requires exact slot join",
            "providerReceiptId":receipt_by_inv.get(a["invocationId"],{}).get("id")} for a in admissions if a.get("assessmentId")==r["assessmentId"]]})
fields = ("deploymentCommitSha","runtimeBuildVersion","executionMode","promptVersion","promptSha256",
          "effectiveInstructionBundleSha256","effectiveSkillsInventory","effectiveSubagentsInventory",
          "effectiveToolsInventory","harnessVersion","appliedHarnessComponentFamilies","fullResourceLimits")
for row in manifest_runs:
    for field in fields:
        row[field]= "UNKNOWN" if field=="executionMode" else NOT
    row["executionEnvironment"]="LOCAL_POSTGRESQL_STORAGE; HISTORICAL_EXECUTOR_NOT_VERIFIED"
    row["modelRouteEvidence"]="Recorded admissions expose requested and resolved model and provider. Receipt absence does not imply no model call."
static_paths = [
    "deepagents/assessment_root/agent.py","deepagents/assessment_root/researcher.py","deepagents/assessment_root/runner.py",
    "deepagents/rule_set_preparation/agent.py","deepagents/rule_set_preparation/selected_rule.py","deepagents/rule_set_preparation/semantic_verifier.py",
    "deepagents/runtime_instruction_bundle.py","deepagents/model_routes_config.py","deepagents/instructions/inventory.json",
    "apps/api/prisma/schema.prisma","apps/api/scripts/export-session-json.ts",
    "apps/api/src/modules/assessment/infrastructure/persistence/assessment-session-export.loader.ts",
    "deepagents/evals/run_manifest.py","deepagents/evals/legal_reasoning/scorer.py",
    "deepagents/rule_set_preparation/xtrareg_eval.py",
]
js("00-provenance/implementation-index.json", {"checkoutCommit":head, "sourceFiles":[
    {"path":x,"sha256":checksum((repo/x).read_bytes())} for x in static_paths if (repo/x).is_file()],
    "currentModelRouteInventory":harness.get("modelRouteSource"),
    "aggregationBoundary":"Canonical persistence, loader, receipt and scorer definitions inspected. The research snapshot projects canonical tables inside a single read-only transaction rather than invoking the independent session export CLI, which owns its connection and may access stored artifacts."},
   "Current repository source digests and canonical static model route parser")
js("00-provenance/execution-manifest.json",{"schemaVersion":"LCSP_RESEARCH_EXECUTION_EXPORT_V1","snapshotAt":ts,
    "extractorCheckoutSha":head,"transactionReadOnly":snapshot["snapshot"]["mode"],"runs":manifest_runs,
    "deploymentPolicy":"Checkout SHA and audited repository commit do not identify historical deployment",
    "observedModelTelemetryCount":len(usage),"historicalArchive":"02-preparation/historical-production-142/"},
    "PostgreSQL run, instruction receipt, repository and provider admission linkage plus local checkout identity")
jl("06-harness/runtime-adoption.jsonl", [{"kind":r["kind"],"runId":r["runId"],"configuredCheckoutBundle":composed["bundleId"],
    "historicalLoadedBundle":NOT,"historicalEffectivePrompt":NOT,"status":"NOT_VERIFIED",
    "observedActions":"05-agent-traces/"} for r in manifest_runs],
    "Per-run availability ledger. Current static composition is not a historical load receipt.")

persisted("07-reliability/runtime-events.jsonl","AssessmentEvent")
jl("07-reliability/lease-history.jsonl", [{"recordType":"CURRENT_PERSISTED_LEASE_SNAPSHOT",**r,
    "heartbeatHistoryStatus":NOT} for r in db["AssessmentRuntime"]],
    "PostgreSQL AssessmentRuntime; no lease-renewal journal verified")
jl("07-reliability/dispatch-history.jsonl",
    [{"recordType":t,**r} for t in ("OutboxMessage","AssessmentRootAdmissionRequest","AssessmentRootExecutionSlot") for r in db[t]],
    "PostgreSQL operational outbox and physical slot records")
jl("07-reliability/recovery-events.jsonl",resume+[x for x in traces if any(w in event_type(x) for w in ("RESUME","RETRY","ERROR","CANCEL","RECOVER"))],
    "Canonical transitions and typed runtime failure/recovery journal entries")
jl("07-reliability/incomplete-runs.jsonl",[r for r in manifest_runs if r["status"] not in {"COMPLETED","SUCCEEDED"}],
    "Stored terminal or incomplete outcomes; retains failures and cancellations")
runtime=db["AssessmentRuntime"][0]
slots=sorted(db["AssessmentRootExecutionSlot"],key=lambda row:row["admittedAt"])
latest=slots[-1] if slots else {}
write("07-reliability/runtime-diagnostics.md",f"""# Runtime diagnostics

The assessment's stored execution state is `{runtime["executionState"]}`, and the locally stored audit request is `{audit[-1]["status"]}`. The read snapshot reports an active lease of `{runtime["hasLiveLease"]}`. The most recent scoped physical slot was recorded as released at `{latest.get("releasedAt")}`. Its admission and outbox receipts are exported separately. Coverage is `{dict(outcomes)}`.

These records establish a divergence between the domain's running label and the absence of an observed active lease after physical slot release. They do not identify the failure that preceded release, the current broker message state, or a worker process exit. Checkpoint IDs and parent IDs are included, but serialized checkpoint payload is withheld. No accepted terminal outcome has been inferred and no retry was requested.

Unavailable evidence includes queue depth per request, current worker process assignment, heartbeat/lease renewal history, and a durable final completion receipt for this incomplete audit. No service was restarted.
""","Read-only state comparisons, explicit cause limitation")

persisted("08-telemetry/model-usage.jsonl","LlmUsageEvent")
persisted("08-telemetry/provider-admissions.jsonl","BillableInvocationAdmission")
persisted("08-telemetry/model-output-evaluations.jsonl","ModelOutputEvaluation")
jl("08-telemetry/provider-cost.jsonl",[
    {"usageEventId":u["id"],"invocationId":u["invocationId"],"provider":u["provider"],"model":u["model"],
     "providerCostCredits":u.get("providerCostCredits"),"chargeMicrocredits":u.get("chargedMicrocredits"),
     "scope":"STORED_UNIT_VALUES","status":"AVAILABLE" if u.get("providerCostCredits") is not None else NOT}
    for u in usage],"Persisted usage cost unit fields. No currency conversion or substitution for null.")
js("08-telemetry/billing-reconciliation.json",{"usageReceipts":db["ModelUsageReceipt"],"reconciliationCases":db["BillingReconciliationCase"]},
    "PostgreSQL receipt and reconciliation metadata; wallet/account IDs excluded")
def elapsed(start,end):
    if not start or not end:
        return None
    return (datetime.fromisoformat(end.replace("Z","+00:00"))-datetime.fromisoformat(start.replace("Z","+00:00"))).total_seconds()
perf=[]
for r in prep:
    calls=[usage_by_admission[a["id"]] for a in admissions if a.get("preparationRunId")==r["id"] and a["id"] in usage_by_admission]
    perf.append({"kind":"PREPARATION","runId":r["id"],"status":r["executionState"],
        "queueSeconds":elapsed(r.get("createdAt"),r.get("startedAt")),"elapsedSeconds":elapsed(r.get("startedAt"),r.get("completedAt")),
        "modelCallReceipts":len(calls),"observedModelDurationMs":sum(u["durationMs"] for u in calls if u["durationMs"] is not None) if any(u["durationMs"] is not None for u in calls) else None,
        "activeProcessingDurationStatus":NOT})
for r in audit:
    perf.append({"kind":"ASSESSMENT_AUDIT","runId":r["requestId"],"status":r["status"],
        "elapsedSeconds":elapsed(r.get("requestedAt"),r.get("completedAt")),
        "modelCallReceipts":None,"observedModelDurationMs":None,"activeProcessingDurationStatus":NOT})
jl("08-telemetry/run-performance.jsonl",perf,"Derived elapsed differences on recorded timestamps only; sum of invocation durations is not wall-clock active duration")
perf_cols=["kind","runId","status","queueSeconds","elapsedSeconds","modelCallReceipts","observedModelDurationMs","activeProcessingDurationStatus"]
worksheet("08-telemetry/performance-summary.csv",perf_cols,[[r.get(k) for k in perf_cols] for r in perf],"Same projection as run-performance.jsonl")
metrics = []
def mechanical(name, numerator, denominator, method, limits):
    metrics.append({"metric":name,"numerator":numerator,"denominator":denominator,
        "value":numerator/denominator if denominator else None,"dataset":ts,
        "method":method,"goldReviewStatus":"NOT_APPLICABLE_MECHANICAL","executionMode":"OFFLINE",
        "status":"MEASURED" if denominator else "NOT_SCORED","limitations":limits})

mechanical("source_chunk_digest_integrity",len(chunks)-len(chunk_hashes),len(chunks),"SHA-256 of stored text compared with stored digest","Checks persisted bytes, not legal meaning")
mechanical("requirement_source_binding_integrity",len(source_binds)-len(bad_binds),len(source_binds),"Exact ID, locator, document, version and digest join","Not proof of semantic grounding")
mechanical("official_corpus_pdf_digest_integrity",sum(p["status"]=="VERIFIED" for p in pdfs),len(pdfs),"Hash checked-in official PDF bytes against pinned manifest","Does not authenticate current legal effect")
mechanical("accepted_decision_coverage",sum(bool(x["decision"] and x["decision"]["state"]=="ACCEPTED") for x in coverage),len(coverage),"Join current coverage to persisted decision identity","Includes NOT_APPLICABLE; not compliance rate")
mechanical("decision_fact_edges_with_resolved_question",sum(bool(x["requestIds"]) for x in impact),len(impact),"Join resolvedFactId on original HITL request","Lineage only; not answer correctness")
mechanical("resolved_question_coverage",sum(x["status"]=="RESOLVED" for x in questions),len(questions),"Stored request status census","Not question necessity or resume success")
mechanical("usage_link_to_settlement_receipt",sum(x["invocationId"] in receipt_by_inv for x in usage),len(usage),"Unique invocation ID join","Missing receipt does not mean zero billed")

score_names = {
    "preparation": ["obligation_precision","obligation_recall","obligation_f1","semantic_fidelity","unsupported_rule_rate","incorrect_scope_inclusion","incorrect_scope_exclusion","missing_conditions","missing_exceptions","actor_action_modality_accuracy","source_citation_correctness"],
    "assessment": ["applicability_precision","applicability_recall","applicability_macro_f1","compliance_precision","compliance_recall","compliance_macro_f1","false_positive_rate","false_negative_rate","evidence_recall","citation_accuracy","unsupported_conclusion_rate","cross_artifact_traceability_semantic"],
    "hitl": ["critical_missing_fact_recall","necessity_precision","unnecessary_question_rate","repeated_question_rate","confirmed_fact_reuse_semantic","resume_success_rate","correct_decision_update_rate"],
    "harness": ["baseline_vs_composed","component_contribution","semantic_quality_delta","negative_control_regression","context_retention","execution_reliability_delta","token_delta","cost_delta","latency_delta","pass_at_1","pass_at_3","pass_at_5"],
}
for family,names in score_names.items():
    for name in names:
        metrics.append({"metric":name,"family":family,"numerator":None,"denominator":None,"value":None,
            "dataset":"LCSP local evidence and separately archived research receipts","method":"Existing canonical scorer requires its admitted evaluation dataset",
            "goldReviewStatus":"INDEPENDENT_REVIEW_NOT_ESTABLISHED","executionMode":"UNKNOWN",
            "status":"NOT_SCORED","limitations":"No qualified independent gold and matched provider runs for this export"})
js("09-evaluation/metrics.json",metrics,"Derived mechanical metrics and explicit independent scoring gates")
metric_cols=["metric","numerator","denominator","value","dataset","method","goldReviewStatus","executionMode","status","limitations"]
worksheet("09-evaluation/metrics.csv",metric_cols,[[r.get(k) for k in metric_cols] for r in metrics],"Same projection as metrics.json")
js("09-evaluation/comparative-results.json",{"status":"UNMATCHED_OBSERVATIONAL_EVIDENCE","matchedProductionPairs":0,
    "historicalScriptedComparison":trace_index_data.get("commonScriptedRevisionComparison"),"semanticDelta":None},
    "Research trace index with distinct original execution mode")
js("09-evaluation/negative-results.json",{
    "researchDecisionRisks":[{"jiraKey":x["jiraKey"],"risks":x.get("keyRisks"),"legalStatus":x.get("legalSemanticStatus")} for x in decision_matrix["decisions"]],
    "failedOrCancelledPreparation":[x for x in accounting if x["terminalState"]!="SUCCEEDED"],
    "unresolvedCoverage":[x for x in coverage if x["decision"] is None],
}, "Canonical archived risk statements and current persisted non-success observations")
write("09-evaluation/scoring-limitations.md",
    "# Scoring limits\n\nMechanical checks have explicit numerators and denominators. No semantic metric was scored without independent reviewed gold. Checked-in scripted and synthetic receipts remain separate. Canonical focused tests exercise validators and do not rerun paid models.\n",
    "Evaluation admission decision and count methodology")

prep_review=[]
for a in accounting:
    result=result_by_run[a["preparationRunId"]]
    out=result.get("output") or {}
    target=a["selectionLocator"] or ""
    parts=target.split("::")
    source_chunks=[chunk_by_id[x["chunkId"]] for x in a["sourceRefs"] if x["chunkId"] in chunk_by_id]
    primary=next((chunk for chunk in source_chunks if chunk["locator"]==target), None)
    if not primary and len(source_chunks)==1:
        primary=source_chunks[0]
    article=next((x[4:] for x in parts if x.startswith("art-")),"")
    clause=next((x[3:] for x in parts if x.startswith("cl-")),"")
    point=next((x[3:] for x in parts if x.startswith("pt-")),"")
    prep_review.append([sources_by_doc.get((primary or {}).get("legalSourceDocumentId"),{}).get("title",""),
        article,clause,point,(primary or {}).get("content"),None,out.get("legalRequirements"),out.get("assessmentRules"),
        [rule.get("criteria") for rule in out.get("assessmentRules",[])], [req.get("applicabilityConditions") for req in out.get("legalRequirements",[])],
        None,{"attempt":a["preparationRunId"],"status":a["terminalState"],"failure":a["failureCode"],"rules":a["outputRuleCount"]},None,None,None,None,None,None])
worksheet("10-human-review/preparation-review.csv",["Document","Article","Clause","Point","Original legal text","Generated claim","Generated requirement","Generated rule","Generated criteria","Applicability conditions","Expected result","Observed result","Semantic correctness","Missing conditions","Missing exceptions","Incorrect scope","Reviewer decision","Reviewer comments"],prep_review,
   "One row per stored selected Preparation attempt; reviewer fields blank")
assess_review=[]
facts_by_id={row["factId"]:row for row in facts}
evidence_by_id={row["evidenceId"]:row for row in evidence_rows}
for row in coverage:
    case=case_by_id[row["assessmentId"]]
    key=(case["ruleSetVersionId"],row["assessmentRuleId"])
    req_ids={x["id"] for x in reqs_for(key)}
    cits=[chunk_by_id[bind["chunkId"]]["content"] for bind in source_binds if bind["legalRequirementRowId"] in req_ids and bind["chunkId"] in chunk_by_id]
    decision=row["decision"] or {}
    did=decision.get("decisionId")
    fact_text=[facts_by_id[e["factId"]]["statement"] for e in impact if e["decisionId"]==did and e["factId"] in facts_by_id]
    evidence=[evidence_by_id[e["evidenceId"]] for e in db["AssessmentDecisionEvidenceDependency"] if e["decisionId"]==did and e["evidenceId"] in evidence_by_id]
    assess_review.append([row["assessmentId"],rule_by_key.get(key,{}).get("concept",row["assessmentRuleId"]),cits,evidence,fact_text,
        decision.get("applicability","NO_DECISION"),None,decision.get("compliance"),None,None,None,None])
worksheet("10-human-review/assessment-review.csv",["Assessment","Rule","Legal text","Repository evidence","Confirmed facts","Actual applicability","Expected applicability","Actual compliance","Expected compliance","Evidence sufficiency","Decision correctness","Reviewer comments"],assess_review,
    "Current coverage, legal provenance and explicit stored decision dependency joins")
hitl_review=[]
for q in questions:
    case=case_by_id[q["assessmentId"]]
    req_text=[r["title"] for r in reqs_for((case["ruleSetVersionId"],q["assessmentRuleId"]))]
    for a in q.get("answers") or [{}]:
        hitl_review.append([q["question"],req_text,q["unresolvedFact"],a.get("answer"),facts_by_id.get(q.get("resolvedFactId"),{}).get("statement") if a.get("proposalStatus")=="ACCEPTED" else None,
            None,None,None,None,None,None])
worksheet("10-human-review/hitl-review.csv",["Question","Legal requirement","Missing fact","User answer","Confirmed fact","Was question necessary?","Was question answerable from repository?","Was answer interpreted correctly?","Was resume correct?","Was final decision correct?","Reviewer comments"],hitl_review,
    "Stored questions/answers and exact fact linkage; reviewer fields blank")
write("10-human-review/review-instructions.md","# Independent review\n\nRecord the expected outcome before examining the agent's actual outcome. Use exact legal passages and pin IDs to compare actors, actions, conditions and exceptions. For HITL, review question necessity separately from answer interpretation and resume. A resolved request can have several stored answer attempts. Leave unsupported conclusions blank.\n",
    "Review package instructions")

coverage_rows=[]
def criterion(issue, identifier, description, state, implementation, test_refs, actual, semantic, gap):
    coverage_rows.append({"issue":issue,"criterion":identifier,"description":description,"status":state,
        "implementationEvidence":implementation,"testEvidence":test_refs,"actualExecutionEvidence":actual,
        "semanticEvaluationEvidence":semantic,"remainingGaps":gap})

reference_paths={}
for item in inv["researchIssues"]:
    issue=item["jiraKey"]
    relevant_reports=[f"09-evaluation/archived-receipts/{x}" for x in item["reports"] if f"09-evaluation/archived-receipts/{x}" in sources]
    reference_paths[issue]=relevant_reports
    for row in item["acceptanceCriteria"]:
        state=row.get("status") or "NOT_VERIFIED"
        if state not in {"VERIFIED","PARTIAL","NOT_VERIFIED","NOT_AVAILABLE","BLOCKED","NOT_APPLICABLE"}:
            state="PARTIAL"
        criterion(issue,row["id"],row.get("originalCriterion"),state,item["affectedModules"],
            {"indexedTests":item["executableTests"],"historicEvidence":trace_index},
            {"archivedReports":relevant_reports,"historicalModes":item["executionModesObserved"],
             "localEvidenceScope": "manifest.json#databaseRowCounts","recordedLiveEvidence":item["recordedLiveEvidence"]},
            {"status":"NOT_SCORED","reviewStatus":item["goldReviewStatus"]}, row.get("evidenceAssessment"))
for index,row in enumerate(decision_matrix["consolidationAcceptance"],1):
    ident=row.get("id") or row.get("criterion") or f"AC{index}"
    criterion("LCSP-428",ident,row,"PARTIAL",[matrix,inventory],[trace_index],
        {"recorded":f"11-research-coverage/references/{trace_index}","snapshot":"00-provenance/execution-manifest.json"},
        {"status":"NOT_SCORED"},"No independent final semantic acceptance in this export")
harness_doc="docs/research/governed-recursive-harness-optimization.md"
for line in (repo/harness_doc).read_text().splitlines():
    match=re.match(r"\| (H\d\d)(?:[ –\-]*[A-Z0-9]*)? ([^|]+) \| ([^|]+) \|",line)
    if not match:
        continue
    ids = [int(v) for v in re.findall(r"H(\d\d)",line.split("|")[1])]
    first=ids[0]
    last=ids[-1]
    for n in range(first,last+1):
        criterion("LCSP-429",f"H{n:02}",match[2],"PARTIAL",[harness_doc,"deepagents/harness_optimization"],
          {"focusedReleaseTest": "deepagents/tests/test_harness_production_release.py","validation":"export-validation.json"},
          {"staticConfig":"06-harness/current-config.json","historicalAdoption":"06-harness/runtime-adoption.jsonl"},{"status":"NOT_SCORED"},match[3])
for n in range(1,17):
    if not any(r["issue"]=="LCSP-429" and r["criterion"]==f"H{n:02}" for r in coverage_rows):
        criterion("LCSP-429",f"H{n:02}","See grouped H09–H12 criteria in governed harness report","PARTIAL",[harness_doc],["deepagents/tests/test_harness_root_probe.py"],
            {"runtime":"06-harness/runtime-adoption.jsonl"},{"status":"NOT_SCORED"},
            "Scripted native controls and static release evidence do not verify matched historical adoption.")
coverage_rows.sort(key=lambda r:(r["issue"],str(r["criterion"])))
js("11-research-coverage/acceptance-matrix.json",coverage_rows,"Archived acceptance text/status with export-specific artifact references; Jira states are not semantic acceptance")
ccols=["issue","criterion","description","status","implementationEvidence","testEvidence","actualExecutionEvidence","semanticEvaluationEvidence","remainingGaps"]
worksheet("11-research-coverage/acceptance-matrix.csv",ccols,[[r.get(k) for k in ccols] for r in coverage_rows],"Same rows as acceptance-matrix.json")
write("11-research-coverage/remaining-gaps.md","# Remaining research gaps\n\n- Independent legal judgments and reviewed holdout gold remain unverified.\n- Matched LIVE before/after evidence remains unavailable for this snapshot.\n- Historical full prompt, skills and subagent fingerprints require linked run receipts.\n- Production scope is represented by checked-in sanitized historical archives only. The PostgreSQL snapshot is local and allowlisted.\n- Consult each criterion for the original indexed scope and present source references.\n","Synthesis of archived criteria and current export authority")
def typed_fact_refs(value):
    if isinstance(value, list):
        for entry in value:
            yield from typed_fact_refs(entry)
    if isinstance(value, dict):
        if value.get("type") == "CONFIRMED_FACT" and value.get("factId"):
            yield value["factId"]
        for entry in value.values():
            yield from typed_fact_refs(entry)

fact_ref_pairs = sorted({(decision["decisionId"], fact_id)
    for decision in decisions for fact_id in typed_fact_refs(decision["decision"])})
canonical_fact_edges = {(edge["decisionId"],edge["factId"]) for edge in impact}
fact_ref_check = [{"decisionId":did,"factId":fid,
    "factRecorded":fid in facts_by_id,"hasDependencyEdge":(did,fid) in canonical_fact_edges,
    "questionIds":questions_by_fact.get(fid,[]),
    "hasAcceptedAnswer":any(q["requestId"] in questions_by_fact.get(fid,[]) and any(
        a.get("proposalStatus")=="ACCEPTED" for a in q["answers"]) for q in questions)}
    for did,fid in fact_ref_pairs]
jl("04-hitl/decision-fact-verification.jsonl",fact_ref_check,
    "Exact CONFIRMED_FACT references in recorded verdicts checked against canonical facts, dependencies and accepted HITL answers")

checks = [
 integrity("Preparation result → run",results,"preparationRunId",run_by_id),
 integrity("Requirement provenance → chunk",source_binds,"chunkId",chunk_by_id),
 integrity("Requirement provenance → requirement",source_binds,"legalRequirementRowId",req_by_id),
 integrity("Rule link → requirement",db["AssessmentRuleLegalRequirement"],"legalRequirementRowId",req_by_id),
 integrity("Rule link → rule",db["AssessmentRuleLegalRequirement"],"assessmentRuleRowId",{r["id"] for r in rules}),
 integrity("Decision → assessment",decisions,"assessmentId",aids),
 integrity("Decision → audit request",decisions,"auditRequestId",{r["requestId"] for r in audit}),
 integrity("Coverage → current decision",coverage,"currentDecisionId",current),
 integrity("Decision fact → decision",impact,"decisionId",current),
 integrity("Decision fact → fact",impact,"factId",facts_by_id),
 integrity("Question → fact",questions,"resolvedFactId",facts_by_id),
 integrity("Question dependency → question",db["AssessmentHumanRequestDependency"],"requestId",{q["requestId"] for q in questions}),
 integrity("Decision evidence → evidence",db["AssessmentDecisionEvidenceDependency"],"evidenceId",evidence_by_id),
 integrity("Fact evidence → evidence",db["AssessmentCaseFactEvidence"],"evidenceId",evidence_by_id),
]
unique = []
for table,keys in {
    "LegalDocumentChunk":["id"],"RuleSetPreparationRun":["id"],"PreparationRuleResult":["id"],
    "LegalRequirement":["id"],"AssessmentRule":["id"],"Assessment":["id"],"AssessmentRuleAuditRequest":["requestId"],
    "AssessmentRuleDecision":["decisionId"],"AssessmentHumanRequest":["requestId"],"AssessmentCaseFact":["factId"],
    "AssessmentEvidence":["evidenceId"],"AssessmentRuntimeEvent":["id"],"AssessmentEvent":["eventId"],
    "checkpoints":["thread_id","checkpoint_ns","checkpoint_id"],"LlmUsageEvent":["id"],
}.items():
    n=len(db[table]); distinct=len({tuple(row.get(field) for field in keys) for row in db[table]})
    unique.append({"table":table,"rows":n,"duplicateCount":n-distinct})

readme=f"""# LCSP Research Evidence

Snapshot UTC {ts}. Collector checkout `{head}`. Database reads ran in one repeatable-read, read-only transaction. Scope is the requested assessment and LCSP repository-only pinned assessments found locally. Local Preparation is scoped to their pinned legal-source version. The checked-in sanitized Nghị định 142 archive is historical production-derived evidence and has a separate provenance record.

| Evidence | Count |
| --- | ---: |
| Local Preparation runs | {len(prep)} |
| Source chunks / structural nodes | {len(chunks)} / {len(db["LegalDocumentNode"])} |
| Selected attempt rows / distinct identified selection locators | {len(accounting)} / {len(set(x["selectionLocator"] for x in accounting if x["selectionLocator"]))} |
| Standalone persisted claims / requirements / rules across the related version history | {len(db["LegalSemanticClaim"])} / {len(requirements)} / {len(rules)} |
| Assessments / audit requests | {len(aids)} / {len(audit)} |
| Historical decisions | {len(decisions)} |
| HITL questions / stored answer attempts / facts | {len(questions)} / {len(answers)} / {len(facts)} |
| Canonical assessment events / boundary journal rows / checkpoint metadata | {len(events)} / {len(traces)} / {len(db["checkpoints"])} |
| Usage rows / settlement receipts | {len(usage)} / {len(db["ModelUsageReceipt"])} |
| Historical runs with exact Harness² version verified | 0 |
| Verified matched LIVE baseline comparisons | 0 |

Preparation execution statuses are `{dict(statuses)}`. The exhaustive accepted/rejected/excluded legal-node denominator is **NOT_RECORDED** in the selected-rule history. Current finding categories are `{dict(outcomes)}`. The requested audit is incomplete. Stored decisions and failed attempts are retained.

## Using this package

- `00-provenance/` gives actual model/provider admission records and explicit unknown historical build, mode and instruction fields.
- `01-legal-sources/` contains stored text, structural context and byte and binding checks.
- `02-preparation/` preserves attempts, entire stored results after filtering, activation history, exact target accounting and historical 142 normalization receipts.
- `03-assessment/` through `05-agent-traces/` preserve accepted and non-terminal coverage, decision history, repository evidence, real HITL text and observable trace events. Exact snippets reconstructed from authorized pinned Git objects are marked derived.
- `06-harness/` gives the checked-in owner-attested release, exact static instruction diffs and a per-run historical availability ledger.
- `07-reliability/` and `08-telemetry/` describe dispatch, leases, incomplete work, usage and cost in recorded native units.
- `09-evaluation/` contains {sum(r["status"]=="MEASURED" for r in metrics)} measured mechanical metrics and {sum(r["status"]=="NOT_SCORED" for r in metrics)} unscored metrics, plus legacy receipts in their original execution modes.
- `10-human-review/` has UTF-8 reviewer worksheets. `11-research-coverage/` maps all {len(set(row["issue"] for row in coverage_rows))} requested tasks to {len(coverage_rows)} criteria/work items.

This archive does not certify legal correctness or LIVE improvement. No model benchmark, provider call, retry, restart, database mutation, deploy, or Jira change was performed.
"""
write("README.md",readme,"Derived snapshot and evidence inventory")
write("export-limitations.md",f"""# Export limitations

- Scope is the local PostgreSQL instance of the existing LCSP API and checked-in historical artifacts. Fresh Production database, queue, operator logs and provider export access were not exercised.
- Current checkout instruction text and release composition do not authenticate historical execution. Provider admissions/receipts show resolved identifiers where recorded. Historical deployment SHA, full executed prompts, exact skills/subagent inventory, global limits and per-run Harness activation are unverified.
- Missing records are represented as availability entries, not evidence rows. The manifest distinguishes absent data from table query failures. Metadata and structured fields were projected through a privacy/secret filter. Exact code ranges are emitted only from the authorized pinned Git repository; unavailable ranges and sensitive-pattern matches are reported separately.
- Hidden chain-of-thought, raw model messages, native checkpoint blobs, non-allowlisted tool results and credentials were excluded. Question, answer and fact are separate stored records. Reader copies do not supersede the source database.
- Source text integrity and cross-artifact references are structural checks only. Both a reviewed gold set and comparable independently controlled historical runs are needed for semantic metrics. No verifier, legal reviewer identity or acceptance was synthesized.
- Historical Nghị định 142 normalized requirements remain distinct from stored claims and rules. See the normalization receipt for the documented differences.
- Git commits and checkout artifacts used here identify source code only. No production config was changed. The export contains nonpublic research evidence and should be shared only with authorized reviewers.
""","Export scope, privacy and denominator policy")

# Verify serialized payloads before including them. The pattern set excludes scripted fixture placeholders
# and only recognizes recognizable credential syntax; this is not a formal PII clearance.
blocked=[]
for name in list(sources):
    path=root/name
    if path.suffix not in {".md",".json",".jsonl",".csv"}:
        continue
    contents=path.read_text()
    if unsafe_snippet.search(contents):
        blocked.append(name)
        pending[name]={"status":"BLOCKED","reason":"Secret or personal identifier pattern found in output; file withheld","checked":sources[name]["source"]}
        del sources[name]
        path.unlink()
parsed=[]
for name, receipt in sources.items():
    path=root/name
    if path.suffix==".json":
        json.loads(path.read_text())
    elif path.suffix==".jsonl":
        rows=[json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        if receipt["recordCount"] is not None and receipt["status"]=="AVAILABLE" and len(rows)!=receipt["recordCount"]:
            raise ValueError(f"Record count mismatch in {name}")
    elif path.suffix==".csv":
        rows=list(csv.reader(path.open(encoding="utf-8-sig",newline="")))
        if rows and any(len(row)!=len(rows[0]) for row in rows):
            raise ValueError(f"Invalid CSV width in {name}")
        if receipt["recordCount"] is not None and len(rows)-1!=receipt["recordCount"]:
            raise ValueError(f"CSV count mismatch in {name}")
    else:
        continue
    parsed.append(name)
validation_log = Path(sys.argv[5]).read_text() if len(sys.argv)>5 else ""
test_line=next((line.strip() for line in validation_log.splitlines()[::-1] if "passed" in line), None)
test_status=int(sys.argv[6]) if len(sys.argv)>6 else None
focused_log = Path(sys.argv[7]).read_text() if len(sys.argv)>7 and Path(sys.argv[7]).exists() else ""
focused_status = int(Path(sys.argv[8]).read_text()) if len(sys.argv)>8 and Path(sys.argv[8]).exists() else None
focused_line=next((line.strip() for line in focused_log.splitlines()[::-1] if "passed" in line), None)
p14_log = Path(sys.argv[9]).read_text() if len(sys.argv)>9 and Path(sys.argv[9]).exists() else ""
p14_status = int(Path(sys.argv[10]).read_text()) if len(sys.argv)>10 and Path(sys.argv[10]).exists() else None
p14_line=next((line.strip() for line in p14_log.splitlines()[::-1] if "passed" in line), None)
js("export-validation.json",{"snapshot":ts,"transactionReadOnly":snapshot["snapshot"]["mode"],"databaseQueryGaps":snapshot["gaps"],
    "formatValidation":{"parsedFiles":len(parsed),"status":"CHECKED"},
    "duplicateChecks":unique,"referentialChecks":checks,"typedDecisionFactReferenceChecks":fact_ref_check,
    "hashChecks":{"chunks":{"checked":len(chunks),"mismatches":chunk_hashes},"legalBindings":{"checked":len(source_binds),"mismatches":bad_binds},"officialPDFs":pdfs},
    "historicalExecutionProvenance":"PARTIAL","sensitivePatternScan":{"withheldFiles":blocked,"status":"CHECKED_PATTERN_SCAN_ONLY"},
    "evidenceAvailability":pending,
    "commands":[{"command":"cd deepagents && .venv/bin/python -m pytest -q tests/test_harness_production_release.py tests/test_xtrareg_preparation_eval.py tests/test_legal_reasoning_vietnam_p14_integration.py",
        "exitCode":test_status,"observedSummary":test_line,"scope":"Canonical loader, XTRAREG and legal reasoning validators; no paid execution"}, {"command":"cd deepagents && .venv/bin/python -m pytest --override-ini=addopts= -q tests/test_harness_production_release.py tests/test_xtrareg_preparation_eval.py","exitCode":focused_status,"observedSummary":focused_line,"scope":"Independent focused retry of offline validator tests only"},
        {"command":"cd deepagents && .venv/bin/python -m pytest --override-ini=addopts= -q tests/test_legal_reasoning_vietnam_p14_integration.py",
        "exitCode":p14_status,"observedSummary":p14_line,"scope":"Canonical Vietnam P14 verification against frozen evidence"}],
    "productionMutationPerformed":False},"Executed format, integrity, secret-pattern and canonical offline validator results")
for script in sorted((root/"export-script").iterdir()):
    if script.is_file():
        sources[str(script.relative_to(root))]={"source":"Reproducible export tooling","recordCount":None,"status":"AVAILABLE"}
entries=[]
for name, receipt in sorted(sources.items()):
    data=(root/name).read_bytes()
    entries.append({"path":name,"sha256":checksum(data),"bytes":len(data),"schemaVersion":"LCSP_RESEARCH_EVIDENCE_V1",**receipt})
manifest={"schemaVersion":"LCSP_RESEARCH_EVIDENCE_MANIFEST_V1","snapshotAt":ts,
    "packagedAt":datetime.now(timezone.utc).isoformat(),"checkoutCommit":head,"source":"Scoped local PostgreSQL and checked-in research archive",
    "assessmentIds":sorted(aids),"databaseRowCounts":tables,"files":entries,"missingOrWithheldEvidence":pending,
    "manifestSelfDigest":"checksums.sha256","checksumIndexSelfDigest":"ZIP SHA-256 supplied separately"}
(root/"manifest.json").write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+"\n")
entries.append({"path":"manifest.json","sha256":checksum((root/"manifest.json").read_bytes())})
(root/"checksums.sha256").write_text("".join(f"{item['sha256']}  {item['path']}\n" for item in entries))
print(json.dumps({"files":len(entries)+1,"withheld":blocked,"issues":sorted({r["issue"] for r in coverage_rows}),
    "criteria":len(coverage_rows),"mechanicalMetrics":sum(r["status"]=="MEASURED" for r in metrics),
    "unscored":sum(r["status"]=="NOT_SCORED" for r in metrics),"integrityGaps":[c for c in checks if c["missing"]],
    "chunkHashMismatches":len(chunk_hashes),"bindMismatches":len(bad_binds),"verifiedPdfs":sum(p["status"]=="VERIFIED" for p in pdfs),
    "distinctTargets":len(set(x["selectionLocator"] for x in accounting if x["selectionLocator"])),
    "clause1":[(x["terminalState"],x["failureCode"],x["outputRuleCount"]) for x in cl1],
    "gitSnippets":sum(r.get("snippet",{}).get("status")=="DERIVED_PINNED_GIT_OBJECT" for r in evidence_rows),
    "questions":len(questions),"answers":len(answers),"subagentRows":len(subagents),"typedFactReferences":fact_ref_check}))
