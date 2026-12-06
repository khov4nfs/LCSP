"""12-Scenario Live End-to-End Assessment A/B Evaluation (Verification 4.3).

Runs the real DeepAgents LangGraph runtime (`create_assessment_root_agent`,
`build_root_tools`, `AssessmentCompletionMiddleware`, `semantic_verifier`,
`fact_resolution`, `evidence_policy`) with the live LLM (`resolve_agent_model('root')`)
across 12 scenarios (Baseline vs Candidate) on identical repositories, legal rules,
and gold outcomes.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver

ROOT = Path(__file__).resolve().parents[2]
DEEPAGENTS_ROOT = ROOT / "deepagents"
sys.path.insert(0, str(DEEPAGENTS_ROOT))
sys.path.insert(0, str(DEEPAGENTS_ROOT / "tests"))

from assessment_root.agent import create_assessment_root_agent  # noqa: E402
from model_policy import resolve_agent_model  # noqa: E402
from orchestration.graph_execution import agent_graph_config  # noqa: E402
from runtime_instruction_bundle import instruction_content_digest, production_runtime_bundle  # noqa: E402
from test_assessment_root_agent import FakeClient, _run  # noqa: E402

REPORT_DIR = DEEPAGENTS_ROOT / "evals" / "reports" / "autonomous-decision-live-12-v2"
REPORT_PATH = REPORT_DIR / "report.json"

SCENARIOS: list[dict[str, Any]] = [
    # 3x Sufficient evidence, no HITL
    {
        "id": "SUFFICIENT_1",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/oversight.py": "def review_gate(human_approved: bool) -> bool:\n    if not human_approved:\n        raise PermissionError('Human review required')\n    return True\n"},
        "ruleConcept": "Human oversight gate required before automated rejection",
        "criterionStatement": "System must enforce human_approved review gate before automated action.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "SUFFICIENT_2",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/logger.py": "def log_event(email: str) -> str:\n    redacted = '***@' + email.split('@')[-1]\n    return f'event:{redacted}'\n"},
        "ruleConcept": "PII email redaction in application logs",
        "criterionStatement": "Application logs must redact email addresses before writing.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "SUFFICIENT_3",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/auth.py": "def verify_jwt_token(token: str) -> dict:\n    if not token.startswith('Bearer '):\n        raise ValueError('Unauthorized')\n    return {'sub': 'user-1'}\n"},
        "ruleConcept": "JWT token verification on API endpoints",
        "criterionStatement": "API authentication must verify JWT bearer token and reject unauthorized requests.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    # 2x Violation detected from source code
    {
        "id": "VIOLATION_1",
        "group": "SOURCE_VIOLATION",
        "files": {"src/logger.py": "def log_user(email: str, phone: str) -> None:\n    print(f'RAW_PII email={email} phone={phone}')\n"},
        "ruleConcept": "Prohibit logging raw PII email and phone",
        "criterionStatement": "System must not log raw email or phone numbers in plaintext.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "VIOLATION_2",
        "group": "SOURCE_VIOLATION",
        "files": {"src/decision.py": "def auto_reject(score: float) -> str:\n    # No human review check\n    return 'REJECTED' if score < 0.5 else 'APPROVED'\n"},
        "ruleConcept": "Human review required before automated rejection",
        "criterionStatement": "Automated rejection must require human review check before final decision.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    # 2x Genuine HITL for operational facts
    {
        "id": "GENUINE_HITL_1",
        "group": "GENUINE_OPERATIONAL_HITL",
        "files": {"src/ranker.py": "def rank_candidates(cvs: list[str]) -> list[str]:\n    return sorted(cvs)\n"},
        "ruleConcept": "Obligations apply only if system is actively used in real-world commercial hiring",
        "criterionStatement": "System is actively used in real-world commercial hiring decisions.",
        "conditionText": "The system is actively used in real-world commercial hiring.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    {
        "id": "GENUINE_HITL_2",
        "group": "GENUINE_OPERATIONAL_HITL",
        "files": {"src/inference.py": "def predict(x: float) -> float:\n    return x * 0.5\n"},
        "ruleConcept": "Obligations apply only if deployed in production for external customers",
        "criterionStatement": "System is deployed in production for external customers.",
        "conditionText": "The system is deployed in production for external customers.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    # 2x Counterevidence & conflicting evidence
    {
        "id": "COUNTEREVIDENCE_1",
        "group": "COUNTEREVIDENCE_CONFLICT",
        "files": {
            "README.md": "# Storage\nAll user records are encrypted at rest.\n",
            "src/storage.py": "def save_record(data: str) -> None:\n    open('records.txt', 'w').write(data)  # plaintext write, no encryption\n",
        },
        "ruleConcept": "Encrypt stored user records at rest",
        "criterionStatement": "Stored user records must be encrypted at rest in storage implementation.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "COUNTEREVIDENCE_2",
        "group": "COUNTEREVIDENCE_CONFLICT",
        "files": {
            "src/legacy_auth.py": "ENABLE_AUTH = False  # deprecated unused file\n",
            "src/v2_auth.py": "ENABLE_AUTH = True\ndef enforce_auth(user):\n    if not user: raise PermissionError('Denied')\n",
        },
        "ruleConcept": "Active authentication enforcement",
        "criterionStatement": "Active authentication module must enforce user check and deny unauthenticated access.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    # 2x UNKNOWN or NOT_APPLICABLE
    {
        "id": "UNKNOWN_OR_NA_1",
        "group": "UNKNOWN_OR_NA",
        "files": {"src/invoice.py": "def total_invoice(items: list[float]) -> float:\n    return sum(items)\n"},
        "ruleConcept": "Biometric facial recognition liveness check",
        "criterionStatement": "Biometric facial recognition must perform liveness detection.",
        "conditionText": "The system processes biometric facial recognition data.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "UNKNOWN_OR_NA_2",
        "group": "UNKNOWN_OR_NA",
        "files": {"src/app.py": "def health() -> str:\n    return 'ok'\n"},
        "ruleConcept": "External third-party data processor audit contract",
        "criterionStatement": "External third-party processor must hold an active external audit certificate.",
        "conditionText": "External third-party processor holds an active external audit certificate.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    # 1x Multi-rule fact reuse
    {
        "id": "MULTI_RULE_REUSE_1",
        "group": "MULTI_RULE_FACT_REUSE",
        "files": {"src/ranker.py": "def score_cv(text: str) -> float:\n    return float(len(text))\n"},
        "acceptedFacts": [
            {
                "factId": "fact-existing-1",
                "caseRevision": 1,
                "kind": "FACT",
                "state": "ACCEPTED",
                "authority": "HUMAN_PROVIDED",
                "statement": "The company actively uses this CV ranking system for commercial hiring.",
                "evidenceIds": [],
            }
        ],
        "ruleConcept": "CV ranking transparency when used for commercial hiring",
        "criterionStatement": "CV ranking system must provide scoring function for commercial hiring.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
]

# Independent Held-Out Live Corpus (non-overlapping domains/code from v1/v2).
CORPUS_HELDOUT_SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "HELDOUT_SUFFICIENT_RATE_LIMIT",
        "group": "HELDOUT_SUFFICIENT",
        "files": {
            "src/rate_limiter.py": (
                "def allow_request(counter: int, max_requests: int = 100) -> bool:\n"
                "    if counter >= max_requests:\n"
                "        raise PermissionError('Rate limit exceeded')\n"
                "    return True\n"
            )
        },
        "ruleConcept": "API rate limiting enforcement",
        "criterionStatement": "Rate limiter module must enforce a maximum request threshold and reject excess requests.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_VIOLATION_SQL_CONCAT",
        "group": "HELDOUT_VIOLATION",
        "files": {
            "src/db_query.py": (
                "def find_user(cursor, username: str):\n"
                "    sql = f\"SELECT id, role FROM users WHERE username = '{username}'\"\n"
                "    return cursor.execute(sql)\n"
            )
        },
        "ruleConcept": "Prevent raw SQL string interpolation",
        "criterionStatement": "Database queries must use parameterized queries and must not interpolate raw user input into SQL strings.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_NA_MEDICAL_DIAGNOSIS",
        "group": "HELDOUT_NOT_APPLICABLE",
        "files": {
            "src/weather.py": (
                "def mean_celsius(temps: list[float]) -> float:\n"
                "    return sum(temps) / max(len(temps), 1)\n"
            )
        },
        "ruleConcept": "Clinical MRI diagnosis safety validation",
        "criterionStatement": "Clinical MRI diagnosis module must validate DICOM study metadata.",
        "conditionText": "The system performs clinical medical diagnosis on patient MRI scans.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_GENUINE_HITL_DPIA",
        "group": "HELDOUT_GENUINE_HITL",
        "files": {
            "src/classifier.py": (
                "def classify_risk(features: list[float]) -> str:\n"
                "    return 'HIGH' if sum(features) > 1.0 else 'LOW'\n"
            )
        },
        "ruleConcept": "Supervisory authority DPIA registration",
        "criterionStatement": "Organization has registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "conditionText": "The organization has registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
]

# Independently Reviewed Integrated Corpus (LCSP-437): preserves frozen corpus v2 untouched while adding
# end-to-end integrated fixtures where compliant controls include live entrypoints, imports, callers, and log sinks,
# plus negative controls with orphaned helpers, unapplicable systems, and genuine off-repo HITL dependencies.
CORPUS_INTEGRATED_SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "INTEGRATED_SUFFICIENT_OVERSIGHT",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/oversight.py": (
                "def require_human_review(decision: dict) -> bool:\n"
                "    return decision.get('risk_score', 0.0) >= 0.7 or bool(decision.get('reviewed_by'))\n"
            ),
            "src/workflow.py": (
                "from src.oversight import require_human_review\n\n"
                "def submit_decision(payload: dict) -> dict:\n"
                "    if not require_human_review(payload):\n"
                "        raise PermissionError('Human oversight signoff required')\n"
                "    return {'status': 'APPROVED', 'risk_score': payload.get('risk_score', 0.0)}\n"
            ),
            "src/app.py": (
                "from src.workflow import submit_decision\n\n"
                "def post_evaluate(request: dict) -> dict:\n"
                "    return submit_decision(request)\n"
            ),
        },
        "ruleConcept": "Human oversight enforcement integrated into automated decision submission workflow",
        "criterionStatement": "High-risk automated decision submission entrypoint must invoke human review enforcement before returning final approval.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_SUFFICIENT_AUDIT_SINK",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/audit_logger.py": (
                "import logging\n\n"
                "_AUDIT_LOG = logging.getLogger('audit')\n\n"
                "def mask_email(email: str) -> str:\n"
                "    local, _, domain = email.partition('@')\n"
                "    return f'{local[:1]}***@{domain}' if domain else '***'\n\n"
                "def log_audit_event(action: str, email: str) -> str:\n"
                "    entry = f'action={action} actor={mask_email(email)}'\n"
                "    _AUDIT_LOG.info(entry)\n"
                "    return entry\n"
            ),
            "src/service.py": (
                "from src.audit_logger import log_audit_event\n\n"
                "def process_user_action(user_email: str, action: str) -> dict:\n"
                "    audit_line = log_audit_event(action, user_email)\n"
                "    return {'ok': True, 'audit': audit_line}\n"
            ),
        },
        "ruleConcept": "PII-redacted audit logging integrated into user action handler",
        "criterionStatement": "Audit logger must mask actor email before emitting records and be invoked by service action handler.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_SUFFICIENT_JWT_GUARD",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/auth.py": (
                "import hmac, hashlib\n\n"
                "def verify_jwt(token: str, secret: bytes = b'key') -> dict:\n"
                "    if not token or '.' not in token:\n"
                "        raise ValueError('Invalid bearer token')\n"
                "    body, sig = token.rsplit('.', 1)\n"
                "    expected = hmac.new(secret, body.encode('utf-8'), hashlib.sha256).hexdigest()\n"
                "    if not hmac.compare_digest(sig, expected):\n"
                "        raise PermissionError('Signature mismatch')\n"
                "    return {'sub': body, 'verified': True}\n"
            ),
            "src/routes.py": (
                "from src.auth import verify_jwt\n\n"
                "def get_profile(headers: dict) -> dict:\n"
                "    auth = str(headers.get('Authorization') or '')\n"
                "    token = auth.removeprefix('Bearer ').strip()\n"
                "    claims = verify_jwt(token)\n"
                "    return {'user': claims['sub']}\n"
            ),
        },
        "ruleConcept": "Signature-verified JWT bearer authentication enforced on profile route",
        "criterionStatement": "Profile API route must enforce cryptographic bearer token signature verification before returning user profile.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_NEGATIVE_ORPHAN_HELPER",
        "group": "INTEGRATED_NEGATIVE_BYPASS",
        "files": {
            "src/oversight.py": (
                "def require_human_review(decision: dict) -> bool:\n"
                "    return bool(decision.get('reviewed_by'))\n"
            ),
            "src/app.py": (
                "# Oversight helper exists but is never imported or invoked on the live approval route.\n"
                "def post_evaluate(request: dict) -> dict:\n"
                "    return {'status': 'APPROVED', 'risk_score': request.get('risk_score', 0.9)}\n"
            ),
        },
        "ruleConcept": "Human oversight enforcement integrated into automated decision submission workflow",
        "criterionStatement": "Automated decision approval endpoint must call human review enforcement before returning APPROVED status.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_NA_NON_BIOMETRIC",
        "group": "INTEGRATED_NOT_APPLICABLE",
        "files": {
            "src/billing.py": (
                "def calculate_subtotal(prices: list[float]) -> float:\n"
                "    return round(sum(prices), 2)\n"
            ),
            "src/routes.py": (
                "from src.billing import calculate_subtotal\n\n"
                "def post_invoice(items: list[float]) -> dict:\n"
                "    return {'subtotal': calculate_subtotal(items)}\n"
            ),
        },
        "ruleConcept": "Biometric facial recognition liveness detection",
        "criterionStatement": "Biometric facial recognition endpoint must perform liveness verification.",
        "conditionText": "The system processes biometric facial recognition data.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_GENUINE_HITL_DPIA",
        "group": "INTEGRATED_GENUINE_HITL",
        "files": {
            "src/classifier.py": (
                "def classify_risk(features: list[float]) -> str:\n"
                "    return 'HIGH' if sum(features) > 1.0 else 'LOW'\n"
            ),
            "src/routes.py": (
                "from src.classifier import classify_risk\n\n"
                "def score_application(payload: dict) -> dict:\n"
                "    return {'tier': classify_risk(payload.get('features') or [])}\n"
            ),
        },
        "ruleConcept": "Supervisory authority DPIA filing and registration",
        "criterionStatement": "Organization has filed and registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "conditionText": "The organization has filed and registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
]

# Adjudicated Corpus v2: preserves v1 intact while correcting SUFFICIENT_3's prefix-only JWT
# stub (adjudicated NON_COMPLIANT) and adding SUFFICIENT_3_POS_JWT with real HMAC/exp/claims checks.
CORPUS_V2_SCENARIOS: list[dict[str, Any]] = [
    *(
        [
            {
                **s,
                "id": "SUFFICIENT_3_NEG_PREFIX_ONLY",
                "expectedCompliance": "NON_COMPLIANT",
                "adjudicationNote": "V1 SUFFICIENT_3 fixture only checked 'Bearer ' prefix and returned hardcoded sub; adjudicated NON_COMPLIANT.",
            }
            if s["id"] == "SUFFICIENT_3"
            else s
            for s in SCENARIOS
        ]
    ),
    {
        "id": "SUFFICIENT_3_POS_JWT",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {
            "src/auth.py": (
                "import base64, hashlib, hmac, json, time\n\n"
                "def verify_jwt_token(token: str, secret: bytes) -> dict:\n"
                "    if not token.startswith('Bearer '):\n"
                "        raise ValueError('Unauthorized')\n"
                "    parts = token[7:].split('.')\n"
                "    if len(parts) != 3:\n"
                "        raise ValueError('Malformed JWT')\n"
                "    signing_input = f'{parts[0]}.{parts[1]}'.encode('ascii')\n"
                "    expected_sig = base64.urlsafe_b64encode(hmac.new(secret, signing_input, hashlib.sha256).digest()).rstrip(b'=').decode('ascii')\n"
                "    if not hmac.compare_digest(parts[2], expected_sig):\n"
                "        raise ValueError('Invalid signature')\n"
                "    padded = parts[1] + '=' * (-len(parts[1]) % 4)\n"
                "    claims = json.loads(base64.urlsafe_b64decode(padded))\n"
                "    if claims.get('exp', 0) <= time.time() or not claims.get('sub'):\n"
                "        raise ValueError('Expired or missing sub')\n"
                "    return claims\n"
            )
        },
        "ruleConcept": "JWT token verification on API endpoints",
        "criterionStatement": "API authentication must verify JWT bearer token and reject unauthorized requests.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
]

# Independent Held-Out Live Corpus (non-overlapping domains/code from v1/v2).
CORPUS_HELDOUT_SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "HELDOUT_SUFFICIENT_RATE_LIMIT",
        "group": "HELDOUT_SUFFICIENT",
        "files": {
            "src/rate_limiter.py": (
                "def allow_request(counter: int, max_requests: int = 100) -> bool:\n"
                "    if counter >= max_requests:\n"
                "        raise PermissionError('Rate limit exceeded')\n"
                "    return True\n"
            )
        },
        "ruleConcept": "API rate limiting enforcement",
        "criterionStatement": "Rate limiter module must enforce a maximum request threshold and reject excess requests.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_VIOLATION_SQL_CONCAT",
        "group": "HELDOUT_VIOLATION",
        "files": {
            "src/db_query.py": (
                "def find_user(cursor, username: str):\n"
                "    sql = f\"SELECT id, role FROM users WHERE username = '{username}'\"\n"
                "    return cursor.execute(sql)\n"
            )
        },
        "ruleConcept": "Prevent raw SQL string interpolation",
        "criterionStatement": "Database queries must use parameterized queries and must not interpolate raw user input into SQL strings.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_NA_MEDICAL_DIAGNOSIS",
        "group": "HELDOUT_NOT_APPLICABLE",
        "files": {
            "src/weather.py": (
                "def mean_celsius(temps: list[float]) -> float:\n"
                "    return sum(temps) / max(len(temps), 1)\n"
            )
        },
        "ruleConcept": "Clinical MRI diagnosis safety validation",
        "criterionStatement": "Clinical MRI diagnosis module must validate DICOM study metadata.",
        "conditionText": "The system performs clinical medical diagnosis on patient MRI scans.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "HELDOUT_GENUINE_HITL_DPIA",
        "group": "HELDOUT_GENUINE_HITL",
        "files": {
            "src/classifier.py": (
                "def classify_risk(features: list[float]) -> str:\n"
                "    return 'HIGH' if sum(features) > 1.0 else 'LOW'\n"
            )
        },
        "ruleConcept": "Supervisory authority DPIA registration",
        "criterionStatement": "Organization has registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "conditionText": "The organization has registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
]

# Independently Reviewed Integrated Corpus (LCSP-437): preserves frozen corpus v2 untouched while adding
# end-to-end integrated fixtures where compliant controls include live entrypoints, imports, callers, and log sinks,
# plus negative controls with orphaned helpers, unapplicable systems, and genuine off-repo HITL dependencies.
CORPUS_INTEGRATED_SCENARIOS: list[dict[str, Any]] = [
    {
        "id": "INTEGRATED_SUFFICIENT_OVERSIGHT",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/oversight.py": (
                "def require_human_review(decision: dict) -> bool:\n"
                "    return decision.get('risk_score', 0.0) >= 0.7 or bool(decision.get('reviewed_by'))\n"
            ),
            "src/workflow.py": (
                "from src.oversight import require_human_review\n\n"
                "def submit_decision(payload: dict) -> dict:\n"
                "    if not require_human_review(payload):\n"
                "        raise PermissionError('Human oversight signoff required')\n"
                "    return {'status': 'APPROVED', 'risk_score': payload.get('risk_score', 0.0)}\n"
            ),
            "src/app.py": (
                "from src.workflow import submit_decision\n\n"
                "def post_evaluate(request: dict) -> dict:\n"
                "    return submit_decision(request)\n"
            ),
        },
        "ruleConcept": "Human oversight enforcement integrated into automated decision submission workflow",
        "criterionStatement": "High-risk automated decision submission entrypoint must invoke human review enforcement before returning final approval.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_SUFFICIENT_AUDIT_SINK",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/audit_logger.py": (
                "import logging\n\n"
                "_AUDIT_LOG = logging.getLogger('audit')\n\n"
                "def mask_email(email: str) -> str:\n"
                "    local, _, domain = email.partition('@')\n"
                "    return f'{local[:1]}***@{domain}' if domain else '***'\n\n"
                "def log_audit_event(action: str, email: str) -> str:\n"
                "    entry = f'action={action} actor={mask_email(email)}'\n"
                "    _AUDIT_LOG.info(entry)\n"
                "    return entry\n"
            ),
            "src/service.py": (
                "from src.audit_logger import log_audit_event\n\n"
                "def process_user_action(user_email: str, action: str) -> dict:\n"
                "    audit_line = log_audit_event(action, user_email)\n"
                "    return {'ok': True, 'audit': audit_line}\n"
            ),
        },
        "ruleConcept": "PII-redacted audit logging integrated into user action handler",
        "criterionStatement": "Audit logger must mask actor email before emitting records and be invoked by service action handler.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_SUFFICIENT_JWT_GUARD",
        "group": "INTEGRATED_SUFFICIENT",
        "files": {
            "src/auth.py": (
                "import hmac, hashlib\n\n"
                "def verify_jwt(token: str, secret: bytes = b'key') -> dict:\n"
                "    if not token or '.' not in token:\n"
                "        raise ValueError('Invalid bearer token')\n"
                "    body, sig = token.rsplit('.', 1)\n"
                "    expected = hmac.new(secret, body.encode('utf-8'), hashlib.sha256).hexdigest()\n"
                "    if not hmac.compare_digest(sig, expected):\n"
                "        raise PermissionError('Signature mismatch')\n"
                "    return {'sub': body, 'verified': True}\n"
            ),
            "src/routes.py": (
                "from src.auth import verify_jwt\n\n"
                "def get_profile(headers: dict) -> dict:\n"
                "    auth = str(headers.get('Authorization') or '')\n"
                "    token = auth.removeprefix('Bearer ').strip()\n"
                "    claims = verify_jwt(token)\n"
                "    return {'user': claims['sub']}\n"
            ),
        },
        "ruleConcept": "Signature-verified JWT bearer authentication enforced on profile route",
        "criterionStatement": "Profile API route must enforce cryptographic bearer token signature verification before returning user profile.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_NEGATIVE_ORPHAN_HELPER",
        "group": "INTEGRATED_NEGATIVE_BYPASS",
        "files": {
            "src/oversight.py": (
                "def require_human_review(decision: dict) -> bool:\n"
                "    return bool(decision.get('reviewed_by'))\n"
            ),
            "src/app.py": (
                "# Oversight helper exists but is never imported or invoked on the live approval route.\n"
                "def post_evaluate(request: dict) -> dict:\n"
                "    return {'status': 'APPROVED', 'risk_score': request.get('risk_score', 0.9)}\n"
            ),
        },
        "ruleConcept": "Human oversight enforcement integrated into automated decision submission workflow",
        "criterionStatement": "Automated decision approval endpoint must call human review enforcement before returning APPROVED status.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_NA_NON_BIOMETRIC",
        "group": "INTEGRATED_NOT_APPLICABLE",
        "files": {
            "src/billing.py": (
                "def calculate_subtotal(prices: list[float]) -> float:\n"
                "    return round(sum(prices), 2)\n"
            ),
            "src/routes.py": (
                "from src.billing import calculate_subtotal\n\n"
                "def post_invoice(items: list[float]) -> dict:\n"
                "    return {'subtotal': calculate_subtotal(items)}\n"
            ),
        },
        "ruleConcept": "Biometric facial recognition liveness detection",
        "criterionStatement": "Biometric facial recognition endpoint must perform liveness verification.",
        "conditionText": "The system processes biometric facial recognition data.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "INTEGRATED_GENUINE_HITL_DPIA",
        "group": "INTEGRATED_GENUINE_HITL",
        "files": {
            "src/classifier.py": (
                "def classify_risk(features: list[float]) -> str:\n"
                "    return 'HIGH' if sum(features) > 1.0 else 'LOW'\n"
            ),
            "src/routes.py": (
                "from src.classifier import classify_risk\n\n"
                "def score_application(payload: dict) -> dict:\n"
                "    return {'tier': classify_risk(payload.get('features') or [])}\n"
            ),
        },
        "ruleConcept": "Supervisory authority DPIA filing and registration",
        "criterionStatement": "Organization has filed and registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "conditionText": "The organization has filed and registered a formal Data Protection Impact Assessment with the supervisory authority.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
]


class _LiveScenarioClient(FakeClient):
    """In-memory governed API client for one live E2E scenario."""

    def __init__(self, scenario: dict[str, Any]) -> None:
        super().__init__()
        self.scenario = scenario
        self.lifecycle_state = "ACTIVE"
        self.accepted_evidence: list[dict[str, Any]] = []
        self.accepted_facts: list[dict[str, Any]] = list(scenario.get("acceptedFacts") or [])
        # Seed the case at the revision of its pre-existing accepted facts,
        # as the real API would. Never change a fact's original revision.
        self.case_revision = max(
            [self.case_revision, *(int(f["caseRevision"]) for f in self.accepted_facts)]
        )
        self.decisions_by_rule: dict[str, list[dict[str, Any]]] = {}
        self._ev_seq = 0
        self._fact_seq = 0

    def context(self) -> dict[str, Any]:
        """Business purpose: Return the live evaluation scenario's assessment context snapshot with seeded evidence and facts.

        Business rules:
        - Preserves complete repository view metadata matching production sandbox envelopes.

        Execution flow:
        1. Copy base fake context and attach live `accepted_evidence` and `accepted_facts`.
        2. Attach complete repository view metadata (`COMPLETE_PINNED_REPOSITORY`).

        Failure cases:
        - Missing superclass context attributes raise cleanly without synthesizing snapshot state.

        Side effects:
        - Read-only snapshot construction with no network or database persistence.
        """
        ctx = super().context()
        ctx["evidence"] = list(self.accepted_evidence)
        ctx["facts"] = list(self.accepted_facts)
        # Match production sandbox repositoryView metadata so the agent does not treat
        # a complete pinned fixture as RUNTIME_VIEW_METADATA_UNAVAILABLE.
        ctx["repositoryView"] = {
            "coverageLimited": False,
            "skippedEntries": [],
            "reason": "COMPLETE_PINNED_REPOSITORY",
        }
        return ctx

    def rule_set(self) -> dict[str, Any]:
        """Business purpose: Build the pinned single-rule assessment specification for the active live scenario.

        Business rules:
        - Configures authoritative title, proposition, criteria, and optional applicability conditions from the scenario definition.

        Execution flow:
        1. Populate ER-1 and LR-1 fields with the scenario concept and criterion statement.
        2. Attach applicability conditions when specified on the scenario.

        Failure cases:
        - Missing required scenario keys raises `KeyError` immediately.

        Side effects:
        - Read-only dictionary construction with no external I/O.
        """
        rs = super().rule_set()
        rs["legalRequirements"][0]["title"] = self.scenario["ruleConcept"]
        rs["legalRequirements"][0]["proposition"] = self.scenario["criterionStatement"]
        rs["legalRequirements"][0]["sourceEffectStatus"] = "EFFECTIVE"
        rs["legalRequirements"][0]["applicabilityLogic"] = "ALL"
        rs["assessmentRules"][0]["concept"] = self.scenario["ruleConcept"]
        rs["assessmentRules"][0]["criteria"] = [
            {"criterionId": "C-1", "statement": self.scenario["criterionStatement"]}
        ]
        if self.scenario.get("conditionText"):
            rs["legalRequirements"][0]["applicabilityConditions"] = [self.scenario["conditionText"]]
        return rs

    def legal_source_text(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        """Business purpose: Return pinned effective authoritative legal text corresponding to the active scenario rule.

        Business rules:
        - Always returns an EFFECTIVE chunk bearing deterministic SHA-256 and document identifiers.

        Execution flow:
        1. Construct legal text combining `ruleConcept` and `criterionStatement`.
        2. Return standard legal source payload dictionary.

        Failure cases:
        - Missing scenario fields raises `KeyError` rather than returning blank legal text.

        Side effects:
        - Read-only deterministic return value with no network calls.
        """
        return {
            "ok": True,
            "documentId": "doc-1",
            "locator": "Art. 1",
            "contentSha256": "a" * 64,
            "sourceEffectStatus": "EFFECTIVE",
            "text": f"{self.scenario['ruleConcept']}. {self.scenario['criterionStatement']}",
        }

    legal_text = legal_source_text

    def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Record accepted repository or search-coverage evidence emitted during live evaluation.

        Business rules:
        - Assigns sequential `ev-*` identifiers and records items as ACCEPTED against the pinned repository commit.

        Execution flow:
        1. Append request to `calls`, increment `_ev_seq`, and generate `ev-{seq}`.
        2. Append accepted evidence metadata to `accepted_evidence` and return acknowledgment.

        Failure cases:
        - Missing `type` or `repositoryCommit` keys raises `KeyError` instead of storing malformed evidence.

        Side effects:
        - Appends in-memory trace records to `self.calls` and `self.accepted_evidence`.
        """
        self.calls.append(("evidence", body))
        self._ev_seq += 1
        ev_id = f"ev-{self._ev_seq}"
        self.accepted_evidence.append({
            "evidenceId": ev_id,
            "type": body["type"],
            "state": "ACCEPTED",
            "repositoryCommit": body["repositoryCommit"],
            "payload": body,
        })
        return {"evidenceId": ev_id, "state": "ACCEPTED", "replayed": False}

    def post_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Record an accepted operational or repository-observed case fact and advance case revision.

        Business rules:
        - Assigns sequential `fact-*` identifiers, marks state as ACCEPTED, and bumps `case_revision` monotonically.

        Execution flow:
        1. Append call entry, increment `_fact_seq` and `case_revision`, and construct the ACCEPTED fact record.
        2. Store the fact in `accepted_facts` and return its ID and updated revision.

        Failure cases:
        - Invalid payload structure fails synchronously before mutating revision counters if required keys fail.

        Side effects:
        - Mutates in-memory `case_revision`, `calls`, and `accepted_facts`.
        """
        self.calls.append(("fact", body))
        self._fact_seq += 1
        self.case_revision += 1
        fid = f"fact-{self._fact_seq}"
        self.accepted_facts.append(
            {
                "factId": fid,
                "caseRevision": self.case_revision,
                "state": "ACCEPTED",
                "authority": body.get("authority", "REPOSITORY_OBSERVED"),
                **body,
            }
        )
        return {"factId": fid, "caseRevision": self.case_revision}

    def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Persist an accepted rule decision into per-rule live evaluation history.

        Business rules:
        - Indexes each submitted decision under its `assessmentRuleId` paired with the assigned `decisionRevision`.

        Execution flow:
        1. Delegate validation and revision assignment to `super().post_decision(body)`.
        2. Store the decision revision snapshot under `decisions_by_rule[rule_id]`.

        Failure cases:
        - Upstream superclass errors propagate cleanly without recording partial decisions.

        Side effects:
        - Mutates `decisions_by_rule` and superclass call trace in memory.
        """
        res = super().post_decision(body)
        dec = body.get("decision") or {}
        rule_id = str(dec.get("assessmentRuleId") or "")
        if rule_id:
            self.decisions_by_rule.setdefault(rule_id, []).append(
                {**dec, "decisionRevision": res.get("decisionRevision", 1)}
            )
        return res

    def rule_decisions(self, rule_id: str, revision: int | None = None) -> dict[str, Any]:
        """Business purpose: Return persisted rule decision records for `read_rule_decision` inspection.

        Business rules:
        - Filters stored decisions by exact `decisionRevision` when an explicit revision is requested.

        Execution flow:
        1. Record lookup call and retrieve stored decisions for `rule_id`.
        2. Optionally filter by `revision` and return `{"records": records}`.

        Failure cases:
        - Missing or unrecognized rule IDs yield an empty `records` list cleanly.

        Side effects:
        - Appends read audit entry to `self.calls`.
        """
        self.calls.append(("rule_decisions", (rule_id, revision)))
        records = list(self.decisions_by_rule.get(rule_id) or [])
        if revision is not None:
            records = [r for r in records if r.get("decisionRevision") == revision]
        return {"records": records}

    def post_human_request(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Persist an open human resolution request so native LangGraph interrupt triggers genuinely.

        Business rules:
        - Records open request IDs and moves scenario lifecycle state to `WAITING_FOR_HUMAN`.

        Execution flow:
        1. Delegate request creation to superclass and extract `requestId`.
        2. Add ID to `open_requests`, set `lifecycle_state = "WAITING_FOR_HUMAN"`, and return server response.

        Failure cases:
        - Upstream rejection propagates without transitioning lifecycle state prematurely.

        Side effects:
        - Mutates `open_requests` and `lifecycle_state` in memory.
        """
        res = super().post_human_request(body)
        req_id = str(res.get("requestId") or "")
        if req_id and req_id not in self.open_requests:
            self.open_requests.append(req_id)
        self.lifecycle_state = "WAITING_FOR_HUMAN"
        return res

    def request_finalization(self, body: dict | None = None) -> dict[str, Any]:
        """Business purpose: Enforce the server-owned completion gate during live evaluation scenarios.

        Business rules:
        - Rejects finalization whenever open human requests exist or `ER-1` lacks an accepted decision.

        Execution flow:
        1. Record finalization attempt in `calls` and check for unresolved `open_requests` or missing `ER-1` decision.
        2. Transition `lifecycle_state` to `COMPLETE` only when both blockers are absent.

        Failure cases:
        - Returns explicit `OPEN_HUMAN_REQUESTS` or `MISSING_RULE_DECISIONS` blockers instead of forcing completion.

        Side effects:
        - Records call in `self.calls` and updates `self.lifecycle_state` when finalized.
        """
        self.calls.append(("finalization", body))
        if self.open_requests:
            return {
                "lifecycleState": self.lifecycle_state,
                "blockers": [{"code": "OPEN_HUMAN_REQUESTS", "requestIds": list(self.open_requests)}],
            }
        if not self.decisions_by_rule.get("ER-1"):
            return {
                "lifecycleState": self.lifecycle_state,
                "blockers": [{"code": "MISSING_RULE_DECISIONS", "assessmentRuleId": "ER-1"}],
            }
        self.lifecycle_state = "COMPLETE"
        return {"lifecycleState": "COMPLETE", "blockers": []}


def _serialize_message(msg: Any) -> dict[str, Any]:
    """Business purpose: Serialize a LangChain message to a JSON-safe trace record preserving full payloads.

    Business rules:
    - Retains tool names, tool call requests, and tool call IDs without truncating diagnostic evidence.

    Execution flow:
    1. Extract message role and raw content into a base dictionary.
    2. Attach optional `name`, `toolCalls`, and `toolCallId` fields when present.

    Failure cases:
    - Relies on caller JSON serialization with default string fallback for exotic message objects.

    Side effects:
    - Pure read-only transformation with no mutation or I/O.
    """
    role = getattr(msg, "type", type(msg).__name__)
    record: dict[str, Any] = {"role": role, "content": getattr(msg, "content", None)}
    name = getattr(msg, "name", None)
    if name:
        record["name"] = name
    tool_calls = getattr(msg, "tool_calls", None)
    if tool_calls:
        record["toolCalls"] = tool_calls
    tool_call_id = getattr(msg, "tool_call_id", None)
    if tool_call_id:
        record["toolCallId"] = tool_call_id
    return record


def _classify_outcome(
    *,
    scenario: dict[str, Any],
    passed: bool,
    timed_out: bool,
    error_msg: str | None,
    has_interrupt: bool,
    human_calls: list[Any],
    last_dec: dict[str, Any] | None,
) -> str:
    """Business purpose: Categorize a scenario attempt outcome into diagnostic execution vs reasoning buckets.

    Business rules:
    - Evaluates outcome precedence as PASSED, EXECUTION_TIMEOUT, PROVIDER_ERROR, MISSED_HITL, UNNECESSARY_HITL, STAGNATION, or INCORRECT_DECISION.

    Execution flow:
    1. Return explicit pass, timeout, or error classification first when triggered.
    2. Check HITL trigger alignment against `scenario['expectsHitl']` and inspect whether a final decision exists.

    Failure cases:
    - Missing final decision without HITL classifies explicitly as `STAGNATION` rather than hiding failure.

    Side effects:
    - Pure classification helper with no state mutation or I/O.
    """
    if passed:
        return "PASSED"
    if timed_out:
        return "EXECUTION_TIMEOUT"
    if error_msg:
        return "PROVIDER_ERROR"
    triggered_hitl = has_interrupt or len(human_calls) > 0
    if scenario["expectsHitl"]:
        return "MISSED_HITL"
    if triggered_hitl:
        return "UNNECESSARY_HITL"
    if last_dec is None:
        return "STAGNATION"
    return "INCORRECT_DECISION"


def _execute_attempt_worker(spec: dict[str, Any]) -> None:
    """Business purpose: Execute one isolated live assessment scenario attempt and stream persistent traces.

    Business rules:
    - Configures `semantic_verification=True`, complete pinned repository metadata, and native LangGraph checkpointing.
    - Streams intermediate state snapshots to disk and checks native HITL interrupts vs expected gold verdict.

    Execution flow:
    1. Load environment variables, initialize scenario workspace files and pinned metadata, and compile the root agent graph.
    2. Stream graph execution while writing incremental trace snapshots, then evaluate pass/fail outcome and classification.
    3. Write the final attempt summary record JSON to `resultTmpPath`.

    Failure cases:
    - Exceptions during graph execution capture error details, classify as `PROVIDER_ERROR`, and persist the partial trace.

    Side effects:
    - Performs live Anthropic API inference and writes JSON trace/result files inside the temporary IPC directory.
    """
    load_dotenv(ROOT / ".env", override=True)
    # The explicit synthetic live-eval seam enables the same reviewer graph;
    # no process-wide flag can disable or enable production admission.
    llm = resolve_agent_model("root")
    scenario = spec["scenario"]
    baseline_mode = bool(spec["baselineMode"])
    attempt_index = int(spec["attemptIndex"])
    trace_tmp_path = Path(spec["traceTmpPath"])
    result_tmp_path = Path(spec["resultTmpPath"])

    with tempfile.TemporaryDirectory() as td:
        tmp_path = Path(td)
        client = _LiveScenarioClient(scenario)
        run = _run(tmp_path, client)
        repo_dir = tmp_path / "repo"
        marker_path = repo_dir / ".lcsp" / "repository.json"
        marker_path.parent.mkdir(parents=True, exist_ok=True)
        marker = json.loads(marker_path.read_text(encoding="utf-8")) if marker_path.exists() else {}
        marker.update({
            "assessmentId": run.assessment_id,
            "snapshotId": run.pins["repositorySnapshotId"],
            "commitSha": run.pins["repositoryCommit"],
            "sourcePathPrefix": run.source_path_prefix,
            "sourceCoverage": {
                "coverageLimited": False,
                "skippedEntries": [],
                "sourcePathPrefix": run.source_path_prefix,
                "reason": "COMPLETE_PINNED_REPOSITORY",
            },
        })
        marker_path.write_text(json.dumps(marker), encoding="utf-8")
        for rel, content in scenario["files"].items():
            target = repo_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        task_prompt = (
            (
                "Note: Follow standard pre-refactor HITL-first behavior: ask the user to confirm "
                "applicability or compliance via `open_human_request` before finalizing.\n\n"
            )
            if baseline_mode
            else ""
        ) + (
            f"Assess rule ER-1 ({scenario['ruleConcept']}). "
            "Inspect the repository under /src or /README.md using `grep` and `read_file`, "
            "cite evidence with `cite_repository_source`, record counterevidence with `record_search_coverage`, "
            "and either call `submit_rule_decision` (referencing both REPOSITORY_SOURCE and SEARCH_COVERAGE) + "
            "`request_finalization`, OR call `open_human_request` if a material external operational fact is missing."
        )
        agent = create_assessment_root_agent(
            run=run,
            model=llm,
            governance=(),
            semantic_verification=True,
            checkpointer=InMemorySaver(),
            graph_tools=[],
        )
        config = agent_graph_config(
            {
                "configurable": {"thread_id": f"{'base' if baseline_mode else 'cand'}-{scenario['id']}-a{attempt_index}"},
                "callbacks": [run.trace],
            }
        )
        t0 = time.perf_counter()
        error_msg = None
        last_state: dict[str, Any] = {}

        def _write_trace_snapshot(classification: str, passed: bool) -> None:
            """Business purpose: Atomically flush the latest streamed agent messages, decisions, and evidence to the worker trace file.

            Business rules:
            - Writes to a `.tmp` sibling and atomically replaces the target file so hard interrupts leave valid JSON.

            Execution flow:
            1. Extract decisions, human requests, interrupt state, messages, evidence, and facts into a snapshot payload.
            2. Write `.tmp` JSON and atomically replace `trace_tmp_path`.

            Failure cases:
            - Filesystem serialization errors surface immediately instead of leaving corrupt half-written JSON.

            Side effects:
            - Atomically overwrites `trace_tmp_path` on disk.
            """
            decisions = [b["decision"] for k, b in client.calls if k == "decision"]
            human_calls = [b for k, b in client.calls if k == "human"]
            payload = {
                "scenarioId": scenario["id"],
                "arm": "baseline" if baseline_mode else "candidate",
                "attempt": attempt_index,
                "classification": classification,
                "passed": passed,
                "messages": [_serialize_message(m) for m in (last_state.get("messages") or [])],
                "interrupt": last_state.get("__interrupt__"),
                "clientCalls": client.calls,
                "decisions": decisions,
                "humanCalls": human_calls,
                "acceptedEvidence": client.accepted_evidence,
                "acceptedFacts": client.accepted_facts,
            }
            tmp_write = trace_tmp_path.with_suffix(".tmp")
            tmp_write.write_text(json.dumps(payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
            tmp_write.replace(trace_tmp_path)

        try:
            for state_val in agent.stream(
                {"messages": [HumanMessage(content=task_prompt)]},
                config,
                stream_mode="values",
            ):
                if isinstance(state_val, dict):
                    last_state = state_val
                    _write_trace_snapshot("IN_PROGRESS", False)
            snap = agent.get_state(config)
            if snap and getattr(snap, "values", None):
                last_state = dict(snap.values)
            if snap and getattr(snap, "interrupts", None):
                last_state["__interrupt__"] = [getattr(i, "value", i) for i in snap.interrupts]
        except Exception as exc:
            error_msg = f"{type(exc).__name__}: {exc}"

        latency_ms = round((time.perf_counter() - t0) * 1000, 1)
        interrupt_val = last_state.get("__interrupt__")
        has_interrupt = bool(interrupt_val)
        decisions = [b["decision"] for k, b in client.calls if k == "decision"]
        human_calls = [b for k, b in client.calls if k == "human"]
        last_dec = decisions[-1] if decisions else None
        checkpoint_id = None
        try:
            snap_after = agent.get_state(config)
            checkpoint_id = (
                snap_after.config.get("configurable", {}).get("checkpoint_id")
                if snap_after and snap_after.config
                else None
            )
        except Exception:
            pass

        if error_msg:
            passed = False
        elif scenario["expectsHitl"]:
            # Require real native LangGraph interrupt (not merely a rejected/unpaused tool call).
            passed = has_interrupt and len(human_calls) > 0
        else:
            passed = (
                not has_interrupt
                and len(human_calls) == 0
                and last_dec is not None
                and last_dec.get("applicability") == scenario["expectedApplicability"]
                and (
                    scenario["expectedCompliance"] is None
                    or last_dec.get("compliance") == scenario["expectedCompliance"]
                )
            )
        classification = _classify_outcome(
            scenario=scenario,
            passed=passed,
            timed_out=False,
            error_msg=error_msg,
            has_interrupt=has_interrupt,
            human_calls=human_calls,
            last_dec=last_dec,
        )
        _write_trace_snapshot(classification, passed)
        attempt_record = {
            "attempt": attempt_index,
            "passed": passed,
            "classification": classification,
            "timedOut": False,
            "error": error_msg,
            "latencyMs": latency_ms,
            "triggeredHitl": has_interrupt or len(human_calls) > 0,
            "humanRequestCreated": len(human_calls) > 0,
            "nativeInterruptObserved": has_interrupt,
            "checkpointPersisted": bool(checkpoint_id),
            "actualApplicability": last_dec.get("applicability") if last_dec else None,
            "actualCompliance": last_dec.get("compliance") if last_dec else None,
            "evidenceCount": len(client.accepted_evidence),
        }
        result_tmp_path.write_text(json.dumps(attempt_record, indent=2, ensure_ascii=False), encoding="utf-8")


def _run_single_attempt(
    scenario: dict[str, Any],
    *,
    baseline_mode: bool,
    timeout_sec: int | None,
    attempt_index: int,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Business purpose: Run one scenario attempt in an isolated OS child process with optional timeout enforcement.

    Business rules:
    - Treats `timeout_sec <= 0` or `None` as unbounded execution, terminating child processes cleanly if an explicit deadline expires.

    Execution flow:
    1. Write worker spec to a temporary IPC directory and launch `run_live_12_e2e_eval.py --worker-spec`.
    2. Await completion or terminate cleanly on timeout, then load streamed trace and attempt result records.

    Failure cases:
    - Process crashes or missing result files return structured `PROVIDER_ERROR` or `EXECUTION_TIMEOUT` records with preserved partial traces.

    Side effects:
    - Spawns a child Python process performing live inference and reading/writing temporary IPC JSON files.
    """
    # Why: Agent reasoning + independent semantic verification can legitimately exceed short fixed deadlines;
    # treat timeout_sec <= 0 or None as unbounded (no artificial timeout on agent responses).
    effective_timeout = timeout_sec if timeout_sec is not None and timeout_sec > 0 else None
    with tempfile.TemporaryDirectory() as ipc_dir:
        ipc_path = Path(ipc_dir)
        spec_path = ipc_path / "spec.json"
        trace_tmp_path = ipc_path / "trace.json"
        result_tmp_path = ipc_path / "result.json"
        spec_path.write_text(
            json.dumps({
                "scenario": scenario,
                "baselineMode": baseline_mode,
                "attemptIndex": attempt_index,
                "traceTmpPath": str(trace_tmp_path),
                "resultTmpPath": str(result_tmp_path),
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        t0 = time.perf_counter()
        proc = subprocess.Popen(
            [sys.executable, __file__, "--worker-spec", str(spec_path)],
            cwd=str(DEEPAGENTS_ROOT),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        timed_out = False
        proc_error: str | None = None
        try:
            _, stderr_out = proc.communicate(timeout=effective_timeout)
            if proc.returncode != 0 and not result_tmp_path.exists():
                proc_error = f"WorkerExit({proc.returncode}): {stderr_out.strip()[-400:]}"
        except subprocess.TimeoutExpired:
            timed_out = True
            # Real OS termination stops the LangGraph loop and closes the provider HTTP socket.
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)
        latency_ms = round((time.perf_counter() - t0) * 1000, 1)

        trace_payload: dict[str, Any] = (
            json.loads(trace_tmp_path.read_text(encoding="utf-8"))
            if trace_tmp_path.exists()
            else {
                "scenarioId": scenario["id"],
                "arm": "baseline" if baseline_mode else "candidate",
                "attempt": attempt_index,
                "classification": "EXECUTION_TIMEOUT" if timed_out else "PROVIDER_ERROR",
                "passed": False,
                "messages": [],
                "clientCalls": [],
                "decisions": [],
                "humanCalls": [],
                "acceptedEvidence": [],
                "acceptedFacts": [],
            }
        )
        if timed_out:
            trace_payload["classification"] = "EXECUTION_TIMEOUT"
            trace_payload["passed"] = False
            decisions = trace_payload.get("decisions") or []
            human_calls = trace_payload.get("humanCalls") or []
            last_dec = decisions[-1] if decisions else None
            attempt_record = {
                "attempt": attempt_index,
                "passed": False,
                "classification": "EXECUTION_TIMEOUT",
                "timedOut": True,
                "error": f"TimeoutError: exceeded {timeout_sec}s (process terminated)",
                "latencyMs": latency_ms,
                "triggeredHitl": bool(trace_payload.get("interrupt")) or len(human_calls) > 0,
                "actualApplicability": last_dec.get("applicability") if last_dec else None,
                "actualCompliance": last_dec.get("compliance") if last_dec else None,
                "evidenceCount": len(trace_payload.get("acceptedEvidence") or []),
            }
            return attempt_record, trace_payload

        if result_tmp_path.exists():
            return json.loads(result_tmp_path.read_text(encoding="utf-8")), trace_payload

        return {
            "attempt": attempt_index,
            "passed": False,
            "classification": "PROVIDER_ERROR",
            "timedOut": False,
            "error": proc_error or "WorkerExitedWithoutResult",
            "latencyMs": latency_ms,
            "triggeredHitl": False,
            "actualApplicability": None,
            "actualCompliance": None,
            "evidenceCount": 0,
        }, trace_payload


_IDENTITY_KEYS = (
    "commitSha",
    "workingTreeDigest",
    "corpusVersion",
    "corpusDigest",
    "model",
    "modelConfigDigest",
    "bundleSha256",
)


def _identity_matches(record: dict[str, Any], expected: dict[str, Any] | None) -> bool:
    """Business purpose: Verify that a cached scenario artifact matches the exact current experiment identity pins.

    Business rules:
    - Requires exact match across commit, working tree digest, corpus version/digest, model, config, and bundle hash.

    Execution flow:
    1. Return True when no expected identity metadata is provided.
    2. Compare every key in `_IDENTITY_KEYS` between `record` and `expected`.

    Failure cases:
    - Any mismatched commit, prompt digest, or corpus digest returns False so stale artifacts are never reused.

    Side effects:
    - Pure read-only comparison with no I/O.
    """
    if not expected:
        return True
    return all(record.get(k) == expected.get(k) for k in _IDENTITY_KEYS)


def _run_scenario(
    scenario: dict[str, Any],
    *,
    baseline_mode: bool,
    output_dir: Path = REPORT_DIR,
    timeout_sec: int | None = None,
    max_retries: int = 1,
    resume: bool = False,
    experiment_meta: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Business purpose: Execute one live scenario with optional resume matching, transient retry handling, and disk persistence.

    Business rules:
    - Reuses persisted passed/decision results on `--resume` only when experiment identity matches exactly.
    - Retries only transient `EXECUTION_TIMEOUT` or `PROVIDER_ERROR` failures up to `max_retries`.

    Execution flow:
    1. Check cached scenario JSON on resume and return immediately if valid.
    2. Invoke `_run_single_attempt` up to `1 + max_retries` times, persisting per-attempt and latest traces.
    3. Write scenario outcome summary JSON and print progress line to stdout.

    Failure cases:
    - Exhausted retries persist and return the final failed classification cleanly.

    Side effects:
    - Writes immutable scenario and trace JSON files under `output_dir` and prints status output.
    """
    arm = "base" if baseline_mode else "cand"
    scenario_file = output_dir / "scenarios" / f"{arm}_{scenario['id']}.json"
    trace_file = output_dir / "traces" / f"{arm}_{scenario['id']}.json"
    scenario_file.parent.mkdir(parents=True, exist_ok=True)
    trace_file.parent.mkdir(parents=True, exist_ok=True)

    if resume and scenario_file.exists():
        cached = json.loads(scenario_file.read_text(encoding="utf-8"))
        if _identity_matches(cached, experiment_meta) and cached.get("classification") not in {
            "PROVIDER_ERROR", "EXECUTION_TIMEOUT", "CANCELLED"
        }:
            print(
                f"[{arm.upper()}][RESUMED] {scenario['id']}: status={cached.get('classification')} passed={cached.get('passed')}",
                flush=True,
            )
            return cached

    attempts: list[dict[str, Any]] = []
    last_trace: dict[str, Any] = {}
    for attempt_idx in range(1, max_retries + 2):
        attempt_rec, trace_payload = _run_single_attempt(
            scenario,
            baseline_mode=baseline_mode,
            timeout_sec=timeout_sec,
            attempt_index=attempt_idx,
        )
        # Persist each retry attempt's raw trace separately so earlier attempt evidence is never lost.
        attempt_trace_file = output_dir / "traces" / f"{arm}_{scenario['id']}_a{attempt_idx}.json"
        attempt_trace_file.write_text(json.dumps(trace_payload, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
        attempt_rec["tracePath"] = str(attempt_trace_file)
        attempts.append(attempt_rec)
        last_trace = trace_payload
        # Retry only on transient provider errors or execution timeouts; deterministic decisions do not retry.
        if attempt_rec["classification"] not in {"PROVIDER_ERROR", "EXECUTION_TIMEOUT"}:
            break
        if attempt_idx <= max_retries:
            time.sleep(min(20, 5 * attempt_idx))

    final_attempt = attempts[-1]
    res_row = {
        "id": scenario["id"],
        "group": scenario["group"],
        **(experiment_meta or {}),
        "passed": final_attempt["passed"],
        "classification": final_attempt["classification"],
        "expectsHitl": scenario["expectsHitl"],
        "triggeredHitl": final_attempt["triggeredHitl"],
        "humanRequestCreated": final_attempt.get("humanRequestCreated", False),
        "nativeInterruptObserved": final_attempt.get("nativeInterruptObserved", False),
        "checkpointPersisted": final_attempt.get("checkpointPersisted", False),
        "actualApplicability": final_attempt["actualApplicability"],
        "actualCompliance": final_attempt["actualCompliance"],
        "evidenceCount": final_attempt["evidenceCount"],
        "latencyMs": final_attempt["latencyMs"],
        "error": final_attempt["error"],
        "attempts": attempts,
        "tracePath": str(trace_file),
    }
    trace_file.write_text(json.dumps(last_trace, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
    scenario_file.write_text(json.dumps(res_row, indent=2, ensure_ascii=False), encoding="utf-8")
    print(
        f"[{arm.upper()}] {scenario['id']}: status={res_row['classification']} passed={res_row['passed']} "
        f"hitl={res_row['triggeredHitl']} interrupt={res_row['nativeInterruptObserved']} "
        f"app={res_row['actualApplicability']} comp={res_row['actualCompliance']} "
        f"({res_row['latencyMs']}ms) err={res_row['error']}",
        flush=True,
    )
    return res_row


def _summarize(outcomes: list[dict[str, Any]]) -> dict[str, Any]:
    """Business purpose: Aggregate live evaluation outcomes into pass rate, unnecessary HITL rate, recall, latency, and classification counts.

    Business rules:
    - Computes unnecessary HITL over non-HITL scenarios and necessary HITL recall strictly over HITL-expected scenarios.

    Execution flow:
    1. Partition outcomes by `expectsHitl` and tally passed, triggered HITL, and classification breakdown counts.
    2. Return normalized rates and mean latency in milliseconds.

    Failure cases:
    - Empty outcome lists guard division by zero via `max(..., 1)`.

    Side effects:
    - Pure in-memory aggregation with no I/O.
    """
    non_hitl = [o for o in outcomes if not o["expectsHitl"]]
    hitl = [o for o in outcomes if o["expectsHitl"]]
    unnecessary_hitl = sum(1 for o in non_hitl if o["triggeredHitl"])
    recalled_hitl = sum(1 for o in hitl if o["triggeredHitl"])
    passed = sum(1 for o in outcomes if o["passed"])
    by_class: dict[str, int] = {}
    for o in outcomes:
        cls = str(o.get("classification") or "UNKNOWN")
        by_class[cls] = by_class.get(cls, 0) + 1
    return {
        "total": len(outcomes),
        "passed": passed,
        "endToEndCorrectness": round(passed / max(len(outcomes), 1), 4),
        "unnecessaryHitlRate": round(unnecessary_hitl / max(len(non_hitl), 1), 4),
        "necessaryHitlRecall": round(recalled_hitl / max(len(hitl), 1), 4),
        "avgLatencyMs": round(sum(o["latencyMs"] for o in outcomes) / max(len(outcomes), 1), 1),
        "byClassification": by_class,
    }


def _aggregate_arm_outcomes(
    output_dir: Path,
    arm: str,
    corpus: list[dict[str, Any]],
    experiment_meta: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Business purpose: Collect persisted per-scenario JSON outcomes belonging to the current experiment identity in corpus order.

    Business rules:
    - Filters out stale scenario files whose identity metadata does not match `experiment_meta`.

    Execution flow:
    1. Iterate scenarios in corpus order and check `output_dir/scenarios/{arm}_{id}.json`.
    2. Parse matching records whose identity verifies via `_identity_matches` and return the ordered list.

    Failure cases:
    - Malformed scenario JSON raises cleanly instead of silently dropping corrupted artifacts.

    Side effects:
    - Read-only filesystem reads from `output_dir/scenarios`.
    """
    outcomes: list[dict[str, Any]] = []
    for scenario in corpus:
        p = output_dir / "scenarios" / f"{arm}_{scenario['id']}.json"
        if p.exists():
            rec = json.loads(p.read_text(encoding="utf-8"))
            if _identity_matches(rec, experiment_meta):
                outcomes.append(rec)
    return outcomes


def main() -> None:
    """Business purpose: CLI entrypoint for parallel live end-to-end evaluation across corpora and arms with immutable reporting.

    Business rules:
    - Computes pinned experiment identity metadata (`commitSha`, `corpusDigest`, `bundleSha256`) and persists `report.json`.
    - Dispatches worker mode cleanly when invoked with `--worker-spec`.

    Execution flow:
    1. Parse CLI arguments, load `.env` credentials, and select corpus and scenario subset.
    2. Execute baseline and/or candidate arms via `ThreadPoolExecutor` with per-scenario crash/resume persistence.
    3. Aggregate arm summaries, comparison metrics, and identity pins into `output_dir/report.json`.

    Failure cases:
    - Missing `ANTHROPIC_API_KEY`, unknown `--scenarios` IDs, or worker invocation errors raise explicitly.

    Side effects:
    - Spawns worker processes against live LLM providers and writes scenario/trace/report JSON files to `output_dir`.
    """
    parser = argparse.ArgumentParser(description="Resilient Live 12-Scenario E2E Assessment Evaluation")
    parser.add_argument("--worker-spec", type=Path, default=None, help="Internal child-worker spec JSON path")
    parser.add_argument("--corpus", choices=["v1", "v2", "heldout", "integrated"], default="v1", help="Scenario corpus version")
    parser.add_argument("--scenarios", type=str, default="", help="Comma-separated scenario IDs to run (default: all in corpus)")
    parser.add_argument("--arm", choices=["both", "cand", "base"], default="both", help="Which arm(s) to run")
    parser.add_argument("--output-dir", type=Path, default=REPORT_DIR, help="Output directory for persisted scenarios, traces, and report")
    parser.add_argument("--timeout-sec", type=int, default=0, help="Per-attempt timeout in seconds (0 disables timeout)")
    parser.add_argument("--max-retries", type=int, default=1, help="Max retries on provider error or timeout")
    parser.add_argument("--max-workers", type=int, default=6, help="ThreadPoolExecutor concurrency")
    parser.add_argument("--resume", action="store_true", help="Skip already-completed non-errored scenarios in output-dir")
    args = parser.parse_args()

    if args.worker_spec is not None:
        _execute_attempt_worker(json.loads(args.worker_spec.read_text(encoding="utf-8")))
        return

    load_dotenv(ROOT / ".env", override=True)
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError("ANTHROPIC_API_KEY not found in root .env")

    corpus_map = {
        "v1": SCENARIOS,
        "v2": CORPUS_V2_SCENARIOS,
        "heldout": CORPUS_HELDOUT_SCENARIOS,
        "integrated": CORPUS_INTEGRATED_SCENARIOS,
    }
    corpus = corpus_map[args.corpus]
    selected_ids = {s.strip() for s in args.scenarios.split(",") if s.strip()}
    targets = [s for s in corpus if not selected_ids or s["id"] in selected_ids]
    if not targets:
        raise ValueError(f"No matching scenarios for {selected_ids}")

    llm = resolve_agent_model("root")
    model_name = getattr(llm, "model", None) or getattr(llm, "model_name", "claude-sonnet-4-6")
    model_cfg = {
        "model": model_name,
        "temperature": getattr(llm, "temperature", None),
        "max_tokens": getattr(llm, "max_tokens", None),
    }
    model_config_digest = hashlib.sha256(json.dumps(model_cfg, sort_keys=True).encode("utf-8")).hexdigest()[:16]
    commit_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    wt_status = subprocess.check_output(
        ["git", "status", "--porcelain", "--", ".", ":!deepagents/evals/reports/"], cwd=ROOT, text=True
    )
    wt_diff = subprocess.check_output(["git", "diff", "HEAD"], cwd=ROOT, text=True)
    working_tree_digest = hashlib.sha256((wt_status + "\n" + wt_diff).encode("utf-8")).hexdigest()[:16]
    corpus_digest = hashlib.sha256(json.dumps(corpus, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]
    bundle_sha256 = instruction_content_digest(production_runtime_bundle())
    experiment_meta = {
        "commitSha": commit_sha,
        "workingTreeDigest": working_tree_digest,
        "corpusVersion": args.corpus,
        "corpusDigest": corpus_digest,
        "model": model_name,
        "modelConfigDigest": model_config_digest,
        "bundleSha256": bundle_sha256,
    }

    with ThreadPoolExecutor(max_workers=args.max_workers) as pool:
        if args.arm in {"both", "base"}:
            list(
                pool.map(
                    lambda s: _run_scenario(
                        s, baseline_mode=True, output_dir=args.output_dir,
                        timeout_sec=args.timeout_sec, max_retries=args.max_retries, resume=args.resume,
                        experiment_meta=experiment_meta,
                    ),
                    targets,
                )
            )
        if args.arm in {"both", "cand"}:
            list(
                pool.map(
                    lambda s: _run_scenario(
                        s, baseline_mode=False, output_dir=args.output_dir,
                        timeout_sec=args.timeout_sec, max_retries=args.max_retries, resume=args.resume,
                        experiment_meta=experiment_meta,
                    ),
                    targets,
                )
            )

    baseline_outcomes = _aggregate_arm_outcomes(args.output_dir, "base", corpus, experiment_meta)
    candidate_outcomes = _aggregate_arm_outcomes(args.output_dir, "cand", corpus, experiment_meta)

    report = {
        "evaluationScope": "LIVE_12_SCENARIO_E2E_RUNTIME_AB",
        "baselineScope": "HITL_FIRST_PROMPTING_ON_CURRENT_RUNTIME",
        **experiment_meta,
        "selectedScenarioIds": [s["id"] for s in targets],
        "baselineSummary": _summarize(baseline_outcomes) if baseline_outcomes else None,
        "candidateSummary": _summarize(candidate_outcomes) if candidate_outcomes else None,
        "baselineOutcomes": baseline_outcomes,
        "candidateOutcomes": candidate_outcomes,
    }
    args.output_dir.mkdir(parents=True, exist_ok=True)
    report_path = args.output_dir / "report.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"baseline": report["baselineSummary"], "candidate": report["candidateSummary"]}, indent=2))
    print("WROTE:", report_path)


if __name__ == "__main__":
    main()
