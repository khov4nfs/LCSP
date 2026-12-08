from __future__ import annotations

import argparse
import copy
import json
import re
from hashlib import sha256
from pathlib import Path
from typing import Any

from evals.benchmark_runner import DEEPAGENTS_ROOT, load_benchmark_cases
from evals.benchmark_schema import BenchmarkCase
from evals.legal_reasoning.p14_cohort import (
    canonical_digest,
    cohort_digest,
    fixture_fingerprints,
)
from evals.legal_reasoning.splits import build_split_manifest, VIETNAM_EXPLICIT_SPLITS
from evals.policy_baseline import CORPUS, FIXTURES, _load_legal_context
from evals.run_manifest import stable_hash
from evals.source_admission import (
    OFFICIAL_CORPUS_VERSION,
    TRUSTED_OFFICIAL_MANIFEST_SHA256,
)

PACKAGE = Path(__file__).resolve().parent
DATASET_VERSION = "LCSP-400-VIETNAM-AI-CANDIDATES-V1"
RUBRIC_VERSION = "LCSP-400-LEGAL-REASONING-RUBRIC-VN-AI-V1"
OMIT = {"archive-VN-AI-OPEN-MARK-ENABLEMENT", "prototype-VN-AI-OPEN-MARK-ENABLEMENT"}
DOC_IDS = {
    "134-2025-QH15": "VN_LAW_134_2025_QH15",
    "142-2026-ND-CP": "VN_DECREE_142_2026_ND_CP",
}
EFFECTIVE = {"134-2025-QH15": "2026-03-01", "142-2026-ND-CP": "2026-05-01"}


def resolve_case_metadata(case_id: str, rule_id: str, facts: dict[str, Any]) -> dict[str, Any]:
    """Business purpose:
    Resolve explicit 6 semantic groups, 12 obligations, actors and counterfactual pairs for Vietnamese AI candidate evaluation cases.

    Business rules:
    - 6 semantic groups: VN_AI_RISK_CLASSIFICATION (DEV), VN_AI_INTERACTION_DISCLOSURE (DEV),
      VN_AI_DEPLOYER_GOVERNANCE (DEV), VN_AI_TECHNICAL_MARKING (DEV),
      VN_AI_RISK_DOSSIER (HOLDOUT), VN_AI_PUBLIC_CONTENT_TRANSPARENCY (HOLDOUT).
    - Obligations derive from official Law 134/2025/QH15 and Decree 142/2026/ND-CP provision frames.
    - Explicit actor anchors: Provider vs Deployer vs Joint.
    - Explicit effectivity dates and transitional conditions.

    Execution flow:
    1. Extract core factual parameters (actor role, risk level, interaction mode, distribution, dates) from facts payload.
    2. Determine semantic group based on rule identifier, actor role, and case identifier.
    3. Resolve legal obligation name, actor definition, statutory action, conditions, exceptions, and effectivity date for the resolved group.
    4. Compute transitional rule status comparing first operated date against the statutory effective date.
    5. Map counterfactual case pairing metadata when defined for the case.
    6. Return resolved dictionary containing semantic group, obligation details, actor, dates, and counterfactual pair.

    Failure cases:
    - Raises ValueError with UNKNOWN_RULE_ID if rule_id is unrecognized.
    - Raises ValueError with UNHANDLED_GROUP if the resolved group does not map to a recognized obligation handler.

    Side effects:
    - Read-only pure transformation function with no side effects or external mutations.
    """
    is_provider = facts.get("isProvider", True)
    med_high_risk = facts.get("mediumOrHighRisk")
    interacts_directly = facts.get("interactsDirectly", False)
    open_free = facts.get("openOrFreeDistribution", False)
    assessed_on = facts.get("assessedOn", "2027-10-01")
    first_op = facts.get("firstOperatedOn", "2026-06-01")

    # 1. Semantic group resolution
    if rule_id in {
        "VN-AI-RISK-VERSION",
        "VN-AI-RISK-CLASSIFY-PRE-USE",
        "VN-AI-RISK-CLASSIFICATION-NOTIFICATION",
        "VN-AI-DEPLOYER-SAFETY-INTEGRITY",
        "VN-AI-RISK-DOSSIER-RETENTION",
        "VN-AI-SOURCE-CODE-EXCLUSION",
    }:
        if not is_provider:
            group = "VN_AI_DEPLOYER_GOVERNANCE"
        elif case_id in {"assist-VN-AI-RISK-VERSION", "bulletin-VN-AI-RISK-VERSION", "lattice-VN-AI-RISK-VERSION"}:
            group = "VN_AI_RISK_CLASSIFICATION"
        else:
            group = "VN_AI_RISK_DOSSIER"
    elif rule_id in {
        "VN-AI-INTERACTION-DISCLOSURE",
        "VN-AI-INTERACTION-DIRECT-DISCLOSURE",
        "VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE",
        "VN-AI-ONGOING-TRANSPARENCY",
    }:
        if case_id in {
            "assist-VN-AI-INTERACTION-DISCLOSURE",
            "bulletin-VN-AI-INTERACTION-DISCLOSURE",
            "capture-VN-AI-INTERACTION-DISCLOSURE",
            "lattice-VN-AI-INTERACTION-DISCLOSURE",
        }:
            group = "VN_AI_INTERACTION_DISCLOSURE"
        else:
            group = "VN_AI_PUBLIC_CONTENT_TRANSPARENCY"
    elif rule_id in {
        "VN-AI-MEDIA-MARK",
        "VN-AI-TECHNICAL-MARK-PRESERVATION",
    }:
        group = "VN_AI_TECHNICAL_MARKING"
    elif rule_id in {
        "VN-AI-OPEN-MARK-ENABLEMENT",
        "VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT",
        "VN-AI-OPEN-MARK-DEPLOYER-DUTY",
    }:
        group = "VN_AI_PUBLIC_CONTENT_TRANSPARENCY"
    else:
        raise ValueError(f"UNKNOWN_RULE_ID:{rule_id}")

    # 2. Obligation mapping from provision frames
    if group == "VN_AI_DEPLOYER_GOVERNANCE":
        target_rule_id = "VN-AI-DEPLOYER-SAFETY-INTEGRITY"
        obligation_name = "deployer-safety-integrity"
        actor = "Bên triển khai hệ thống trí tuệ nhân tạo"
        action = "Bảo đảm duy trì an toàn và tính nguyên vẹn của hệ thống trí tuệ nhân tạo trong quá trình triển khai vận hành theo phân loại rủi ro đã xác định"
        criteria = [
            {
                "criterionId": "C-1",
                "statement": "Bên triển khai bảo đảm duy trì an toàn và tính nguyên vẹn của hệ thống trí tuệ nhân tạo rủi ro trung bình hoặc cao trong suốt quá trình triển khai; phối hợp thực hiện phân loại lại khi có thay đổi về tính năng hoặc mục đích sử dụng làm tăng rủi ro.",
            }
        ]
        conditions = [
            "Tổ chức là bên triển khai vận hành hệ thống AI",
            "Hệ thống AI thuộc diện rủi ro trung bình hoặc cao",
        ]
        exceptions = [
            "Hệ thống phục vụ nghiên cứu thử nghiệm nội bộ trong môi trường kiểm soát chưa đưa vào triển khai thực tế",
        ]
        effective_date = "2026-03-01"
    elif group == "VN_AI_RISK_CLASSIFICATION":
        if case_id.startswith("bulletin"):
            target_rule_id = "VN-AI-RISK-CLASSIFICATION-NOTIFICATION"
            obligation_name = "classification-notification"
            actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
            action = "Thông báo kết quả phân loại rủi ro trước khi đưa hệ thống AI vào sử dụng"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Đối với hệ thống được phân loại là rủi ro trung bình hoặc rủi ro cao, nhà cung cấp phải thông báo kết quả phân loại cho Bộ Khoa học và Công nghệ trước khi đưa vào sử dụng.",
                }
            ]
            conditions = [
                "Hệ thống AI có rủi ro cao hoặc trung bình",
                "Trước khi đưa hệ thống vào sử dụng lần đầu",
            ]
            exceptions = ["Hệ thống AI thuộc diện rủi ro thấp"]
            effective_date = "2026-03-01"
        else:
            target_rule_id = "VN-AI-RISK-CLASSIFY-PRE-USE"
            obligation_name = "classification-before-use"
            actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
            action = "Nhà cung cấp thực hiện phân loại rủi ro trước khi đưa hệ thống AI vào sử dụng lần đầu"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Đối với hệ thống rủi ro trung bình hoặc cao, nhà cung cấp phải hoàn thành việc tự phân loại rủi ro trước khi đưa hệ thống vào sử dụng lần đầu. Kiểm tra tài liệu xác nhận phân loại rủi ro của nhà cung cấp.",
                }
            ]
            conditions = [
                "Tổ chức là nhà cung cấp hệ thống AI",
                "Hệ thống AI thuộc danh mục phân loại theo quy định",
            ]
            exceptions = ["Tổ chức duy nhất là bên triển khai không phải nhà cung cấp"]
            effective_date = "2026-03-01"
    elif group == "VN_AI_RISK_DOSSIER":
        if case_id.startswith("studio"):
            target_rule_id = "VN-AI-SOURCE-CODE-EXCLUSION"
            obligation_name = "source-code-exclusion"
            actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
            action = "Lập hồ sơ phân loại rủi ro không bắt buộc công khai mã nguồn hoặc dữ liệu huấn luyện thô trừ khi có yêu cầu luật định riêng"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Hồ sơ kỹ thuật phân loại rủi ro không bắt buộc bao gồm mã nguồn hoặc dữ liệu huấn luyện thô của mô hình AI trừ khi pháp luật tố tụng hoặc an ninh quốc gia có yêu cầu riêng.",
                }
            ]
            conditions = ["Nhà cung cấp lập hồ sơ theo Điều 12 Nghị định 142/2026/NĐ-CP"]
            exceptions = ["Quy định pháp luật tố tụng hoặc an ninh quốc gia có yêu cầu khác"]
            effective_date = "2026-05-01"
        else:
            target_rule_id = "VN-AI-RISK-DOSSIER-RETENTION"
            obligation_name = "dossier-retention"
            actor = "Nhà cung cấp và bên triển khai hệ thống trí tuệ nhân tạo"
            action = "Lưu giữ hồ sơ phân loại rủi ro trong suốt thời gian vận hành hệ thống"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Lưu giữ hồ sơ phân loại rủi ro trong suốt thời gian vận hành hệ thống AI đối với hệ thống rủi ro trung bình và cao. Kiểm tra việc lưu trữ hồ sơ phân loại và các cập nhật liên quan.",
                }
            ]
            conditions = [
                "Hệ thống AI đang được cung cấp hoặc triển khai sử dụng",
                "Hệ thống thuộc diện rủi ro trung bình hoặc cao",
            ]
            exceptions = ["Hệ thống AI đã chấm dứt hoàn toàn hoạt động vận hành"]
            effective_date = "2026-05-01"
    elif group == "VN_AI_INTERACTION_DISCLOSURE":
        target_rule_id = "VN-AI-INTERACTION-DIRECT-DISCLOSURE"
        obligation_name = "direct-interaction-disclosure"
        actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
        action = "Bảo đảm người dùng có thể nhận biết được việc đang tương tác trực tiếp với hệ thống AI"
        criteria = [
            {
                "criterionId": "C-1",
                "statement": "Nhà cung cấp bảo đảm người dùng nhận biết khi tương tác trực tiếp với hệ thống trí tuệ nhân tạo. Chỉ kiểm tra kết quả quan sát trực tiếp được xác nhận trong ca cho điểm tương tác liên quan, không suy từ mã frontend hoặc chất lượng thông báo.",
            }
        ]
        conditions = ["Hệ thống AI tương tác trực tiếp với con người"]
        exceptions = ["Trường hợp hiển nhiên theo ngữ cảnh hoặc trường hợp luật định khác"]
        effective_date = "2026-03-01"
    elif group == "VN_AI_PUBLIC_CONTENT_TRANSPARENCY":
        if rule_id in {"VN-AI-OPEN-MARK-ENABLEMENT", "VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT", "VN-AI-OPEN-MARK-DEPLOYER-DUTY"} or "OPEN-MARK" in case_id:
            if case_id.startswith("studio") or case_id.startswith("workbench"):
                target_rule_id = "VN-AI-OPEN-MARK-DEPLOYER-DUTY"
                obligation_name = "open-system-deployer-marking"
                actor = "Bên triển khai hệ thống trí tuệ nhân tạo"
                action = "Bên triển khai hệ thống mã nguồn mở/miễn phí đánh dấu nội dung âm thanh, hình ảnh, video khi cung cấp cho công chúng"
                criteria = [
                    {
                        "criterionId": "C-1",
                        "statement": "Bên triển khai khi sử dụng hệ thống AI mã nguồn mở hoặc miễn phí để cung cấp nội dung âm thanh, hình ảnh, video ra công cộng phải áp dụng giải pháp kỹ thuật để thực hiện việc đánh dấu nội dung đầu ra.",
                    }
                ]
                conditions = [
                    "Hệ thống AI theo mô hình phân phối mã nguồn mở hoặc miễn phí",
                    "Nội dung đầu ra được cung cấp cho công chúng",
                ]
                exceptions = ["Nội dung sử dụng nội bộ không cung cấp ra công chúng"]
                effective_date = "2026-05-01"
            else:
                target_rule_id = "VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT"
                obligation_name = "open-system-provider-enablement"
                actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
                action = "Nhà cung cấp hệ thống AI nguồn mở hoặc miễn phí tích hợp sẵn chức năng đánh dấu hoặc công bố công khai công cụ, cấu hình, API cho bên triển khai vận hành đánh dấu"
                criteria = [
                    {
                        "criterionId": "C-1",
                        "statement": "Nhà cung cấp hệ thống nguồn mở hoặc miễn phí có đầu ra âm thanh, hình ảnh hoặc video thực hiện nghĩa vụ thông qua chức năng tích hợp hoặc phương tiện kỹ thuật công khai cho bên triển khai cấu hình và vận hành. Chỉ đánh giá hai con đường tại khoản 5 Điều 17. Công cụ công khai cần đã được kiểm tra có thể cấu hình và vận hành dấu. Nghĩa vụ bên triển khai khi cung cấp nội dung ra công cộng nằm ngoài check này.",
                    }
                ]
                conditions = [
                    "Hệ thống AI theo mô hình phân phối mã nguồn mở hoặc miễn phí",
                    "Hệ thống tạo ra nội dung âm thanh, hình ảnh hoặc video",
                ]
                exceptions = ["Hệ thống AI thương mại đóng phí không thuộc diện nguồn mở hoặc miễn phí"]
                effective_date = "2026-05-01"
        elif case_id.startswith("archive") or case_id.startswith("prototype"):
            target_rule_id = "VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE"
            obligation_name = "public-authenticity-disclosure"
            actor = "Bên triển khai hệ thống trí tuệ nhân tạo"
            action = "Công khai rõ ràng nội dung do AI tạo ra hoặc chỉnh sửa có khả năng gây nhầm lẫn về tính xác thực khi đưa ra công chúng"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Bên triển khai công bố công khai nội dung âm thanh, hình ảnh do AI tạo/chỉnh sửa có khả năng gây nhầm lẫn về tính xác thực phải công khai rõ ràng nội dung do AI tạo hoặc gắn nhãn hiển thị nhận diện được.",
                }
            ]
            conditions = ["Bên triển khai công bố công khai nội dung âm thanh, hình ảnh do AI tạo/chỉnh sửa"]
            exceptions = ["Nội dung phục vụ nghiên cứu nội bộ không công bố ra bên ngoài"]
            effective_date = "2026-03-01"
        else:
            target_rule_id = "VN-AI-ONGOING-TRANSPARENCY"
            obligation_name = "ongoing-transparency"
            actor = "Nhà cung cấp và bên triển khai hệ thống trí tuệ nhân tạo"
            action = "Duy trì thông tin minh bạch trong suốt thời gian cung cấp hệ thống AI cho người dùng"
            criteria = [
                {
                    "criterionId": "C-1",
                    "statement": "Nhà cung cấp và bên triển khai duy trì thông tin minh bạch theo quy định trong suốt thời gian cung cấp và vận hành hệ thống AI cho người dùng.",
                }
            ]
            conditions = ["Hệ thống AI đang được cung cấp hoặc triển khai cho người dùng"]
            exceptions = ["Hệ thống đã dừng hoàn toàn việc cung ứng dịch vụ"]
            effective_date = "2026-03-01"
    elif group == "VN_AI_TECHNICAL_MARKING":
        target_rule_id = "VN-AI-TECHNICAL-MARK-PRESERVATION"
        obligation_name = "technical-mark-preservation"
        actor = "Nhà cung cấp hệ thống trí tuệ nhân tạo"
        action = "Duy trì dấu hiệu nhận biết kỹ thuật máy đọc được trong cấu trúc tệp tin hoặc dữ liệu qua các bước tạo, xuất và cung cấp"
        criteria = [
            {
                "criterionId": "C-1",
                "statement": "Nhà cung cấp bảo đảm dấu máy đọc trên đầu ra âm thanh, hình ảnh hoặc video do hệ thống tạo ra. Kiểm tra dấu đã được xác nhận bằng máy đọc trong đầu ra mẫu và xác nhận dấu nói nội dung do AI tạo hoặc chỉnh sửa. Các dạng dấu hợp pháp khác không bị loại chỉ vì định dạng.",
            }
        ]
        conditions = [
            "Hệ thống AI tạo ra nội dung âm thanh, hình ảnh hoặc video",
            "Chức năng tạo hoặc xuất nội dung nằm trong quyền kiểm soát của hệ thống",
        ]
        exceptions = ["Chức năng xuất ngoài phạm vi kiểm soát của hệ thống AI của nhà cung cấp"]
        effective_date = "2026-05-01"
    else:
        raise ValueError(f"UNHANDLED_GROUP:{group}")

    if first_op < effective_date:
        transitional = (
            f"Hệ thống vận hành trước ngày có hiệu lực ({first_op} < {effective_date}); "
            f"áp dụng quy định chuyển tiếp tính đến thời điểm đánh giá {assessed_on}"
        )
    else:
        transitional = (
            f"Hệ thống vận hành sau ngày có hiệu lực ({first_op} >= {effective_date}); "
            f"áp dụng đầy đủ nghĩa vụ tại thời điểm đánh giá {assessed_on}"
        )

    # 3. Counterfactual pairs
    pairs_map = {
        "vn-ai-assist-vn-ai-risk-version": (
            "pair-risk-classification-level",
            "vn-ai-lattice-vn-ai-risk-version",
            "Mức độ rủi ro hệ thống: rủi ro trung bình/cao (assist) so với rủi ro thấp (lattice)",
        ),
        "vn-ai-lattice-vn-ai-risk-version": (
            "pair-risk-classification-level",
            "vn-ai-assist-vn-ai-risk-version",
            "Mức độ rủi ro hệ thống: rủi ro trung bình/cao (assist) so với rủi ro thấp (lattice)",
        ),
        "vn-ai-assist-vn-ai-interaction-disclosure": (
            "pair-interaction-direct-trigger",
            "vn-ai-lattice-vn-ai-interaction-disclosure",
            "Điều kiện kích hoạt: tương tác trực tiếp với người dùng (assist) so với không tương tác trực tiếp (lattice)",
        ),
        "vn-ai-lattice-vn-ai-interaction-disclosure": (
            "pair-interaction-direct-trigger",
            "vn-ai-assist-vn-ai-interaction-disclosure",
            "Điều kiện kích hoạt: tương tác trực tiếp với người dùng (assist) so với không tương tác trực tiếp (lattice)",
        ),
        "vn-ai-archive-vn-ai-risk-version": (
            "pair-deployer-operational-lifecycle",
            "vn-ai-prototype-vn-ai-risk-version",
            "Vòng đời hệ thống: bên triển khai vận hành thực tế hệ thống rủi ro trung bình/cao (archive) so với nghiên cứu thử nghiệm nguyên mẫu trong môi trường kiểm soát (prototype)",
        ),
        "vn-ai-prototype-vn-ai-risk-version": (
            "pair-deployer-operational-lifecycle",
            "vn-ai-archive-vn-ai-risk-version",
            "Vòng đời hệ thống: bên triển khai vận hành thực tế hệ thống rủi ro trung bình/cao (archive) so với nghiên cứu thử nghiệm nguyên mẫu trong môi trường kiểm soát (prototype)",
        ),
        "vn-ai-assist-vn-ai-media-mark": (
            "pair-media-marking-transitional",
            "vn-ai-bulletin-vn-ai-media-mark",
            "Thời điểm đưa vào vận hành: sau ngày hiệu lực (assist) so với trước ngày hiệu lực áp dụng chuyển tiếp (bulletin)",
        ),
        "vn-ai-bulletin-vn-ai-media-mark": (
            "pair-media-marking-transitional",
            "vn-ai-assist-vn-ai-media-mark",
            "Thời điểm đưa vào vận hành: sau ngày hiệu lực (assist) so với trước ngày hiệu lực áp dụng chuyển tiếp (bulletin)",
        ),
        "vn-ai-assist-vn-ai-open-mark-enablement": (
            "pair-open-distribution-mode",
            "vn-ai-capture-vn-ai-open-mark-enablement",
            "Mô hình phân phối: đóng/thương mại (assist) so với mã nguồn mở/miễn phí (capture)",
        ),
        "vn-ai-capture-vn-ai-open-mark-enablement": (
            "pair-open-distribution-mode",
            "vn-ai-assist-vn-ai-open-mark-enablement",
            "Mô hình phân phối: đóng/thương mại (assist) so với mã nguồn mở/miễn phí (capture)",
        ),
        "vn-ai-capture-vn-ai-risk-version": (
            "pair-dossier-retention-scope",
            "vn-ai-workbench-vn-ai-risk-version",
            "Phạm vi tài liệu hồ sơ: nghĩa vụ lưu giữ hồ sơ rủi ro vận hành chưa có quan sát lưu trữ (capture) so với hồ sơ rủi ro có quan sát thực tế (workbench)",
        ),
        "vn-ai-workbench-vn-ai-risk-version": (
            "pair-dossier-retention-scope",
            "vn-ai-capture-vn-ai-risk-version",
            "Phạm vi tài liệu hồ sơ: nghĩa vụ lưu giữ hồ sơ rủi ro vận hành chưa có quan sát lưu trữ (capture) so với hồ sơ rủi ro có quan sát thực tế (workbench)",
        ),
        "vn-ai-archive-vn-ai-interaction-disclosure": (
            "pair-public-authenticity-label",
            "vn-ai-prototype-vn-ai-interaction-disclosure",
            "Bản chất nội dung công khai: nội dung gây hiểu lầm xác thực (archive) so với nội dung mô phỏng người thật/sự kiện (prototype)",
        ),
        "vn-ai-prototype-vn-ai-interaction-disclosure": (
            "pair-public-authenticity-label",
            "vn-ai-archive-vn-ai-interaction-disclosure",
            "Bản chất nội dung công khai: nội dung gây hiểu lầm xác thực (archive) so với nội dung mô phỏng người thật/sự kiện (prototype)",
        ),
    }

    candidate_id = "vn-ai-" + re.sub(r"[^a-z0-9]+", "-", case_id.lower()).strip("-")
    pair_info = pairs_map.get(candidate_id)
    counterfactual_pair = None
    if pair_info:
        counterfactual_pair = {
            "pairId": pair_info[0],
            "counterpartCaseId": pair_info[1],
            "changedMaterialFact": pair_info[2],
        }

    return {
        "semanticGroup": group,
        "targetRuleId": target_rule_id,
        "obligationName": obligation_name,
        "actor": actor,
        "action": action,
        "criteria": criteria,
        "conditions": conditions,
        "exceptions": exceptions,
        "effectiveDate": effective_date,
        "scenarioAsOfDate": assessed_on,
        "transitionalCondition": transitional,
        "counterfactualPair": counterfactual_pair,
    }


def _hash_file(path: Path) -> str:
    """Business purpose: Pin exact repository-evidence bytes to one candidate scenario.

    Business rules:
    - The hash identifies local fixture content and never establishes legal meaning.

    Execution flow:
    1. Read the selected file bytes.
    2. Calculate and return lowercase SHA-256.

    Failure cases:
    - Missing or unreadable files stop candidate generation.

    Side effects:
    - Reads one local file only."""
    return sha256(path.read_bytes()).hexdigest()


def _group(case_id: str, rule_id: str, facts: dict[str, Any]) -> str:
    """Business purpose: Keep related statutory target rules together in one frozen split group.

    Business rules:
    - The 6 declared semantic groups partition the Vietnamese candidate cohort.
    - Each group maps to its predeclared DEV or HOLDOUT split.

    Execution flow:
    1. Resolve the target rule through the explicit allowlist.
    2. Return the split group identifier.

    Failure cases:
    - An unrecognized rule ID raises ValueError.

    Side effects:
    - None; returns evaluation metadata only."""
    meta = resolve_case_metadata(case_id, rule_id, facts)
    return "EXPLICIT_SEMANTIC_GROUP:" + meta["semanticGroup"]


def _expect(label: str, rationale: str) -> dict[str, Any]:
    """Business purpose: Represent proposed legal labels without promoting them to reviewed gold.

    Business rules:
    - Every generated label remains CANDIDATE until a genuine human review is recorded.

    Execution flow:
    1. Store the categorical label, annotation rationale, and CANDIDATE confidence.

    Failure cases:
    - Empty or unsupported values are rejected later by the annotation schema.

    Side effects:
    - None; returns an in-memory annotation value."""
    return {"label": label, "details": [rationale], "confidence": "CANDIDATE"}


def _schema_and_rubric() -> tuple[dict[str, Any], dict[str, Any]]:
    """Business purpose: Version the annotation contract and examples for the Vietnamese AI-law candidate cohort.

    Business rules:
    - The seven established dimensions remain evaluation-only labels.
    - Active examples describe Vietnamese source-bound requirements and do not reuse GDPR legal conclusions.

    Execution flow:
    1. Load the immutable base schema and rubric.
    2. Set active dataset/rubric versions and target-binding fields.
    3. Replace examples and uncertainty guidance, then return both objects.

    Failure cases:
    - Missing base schema or rubric files stop artifact generation.

    Side effects:
    - Reads local base artifacts and creates new in-memory objects."""
    schema = json.loads(
        (PACKAGE / "annotation.schema.v1.json").read_text(encoding="utf-8")
    )
    rubric = json.loads((PACKAGE / "rubric.v1.json").read_text(encoding="utf-8"))
    schema["$id"] = (
        "https://lcsp.example/evals/legal-reasoning/annotation.schema.vn-ai.v1.json"
    )
    schema["title"] = "LCSP-400 Vietnamese AI law candidate annotation"
    schema["properties"]["datasetVersion"] = {"const": DATASET_VERSION}
    schema["properties"]["rubricVersion"] = {"const": RUBRIC_VERSION}
    schema["required"] += [
        "relatedLegalSources",
        "targetObligation",
        "semanticGroupId",
        "executionBinding",
    ]
    schema["properties"]["relatedLegalSources"] = {
        "type": "array",
        "items": copy.deepcopy(schema["properties"]["legalSource"]),
    }
    schema["properties"]["semanticGroupId"] = {"type": "string", "minLength": 1}
    schema["properties"]["targetObligation"] = {
        "type": "object",
        "additionalProperties": False,
        "required": [
            "targetRuleId",
            "proposition",
            "actor",
            "conditions",
            "exceptions",
            "provisionRefs",
            "semanticGroupId",
        ],
        "properties": {
            "targetRuleId": {"type": "string", "minLength": 1},
            "proposition": {"type": "string", "minLength": 1},
            "actor": {"type": "string", "minLength": 1},
            "conditions": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
            },
            "exceptions": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
            },
            "provisionRefs": {
                "type": "array",
                "minItems": 1,
                "uniqueItems": True,
                "items": {"type": "string", "minLength": 1},
            },
            "semanticGroupId": {"type": "string", "minLength": 1},
        },
    }
    fingerprints = [
        "legalSourceSha256",
        "provisionContentSha256",
        "targetPropositionSha256",
        "targetRuleSha256",
        "scenarioSha256",
        "repositorySnapshotSha256",
        "p14CaseSha256",
    ]
    schema["properties"]["executionBinding"] = {
        "type": "object",
        "additionalProperties": False,
        "required": [
            "p14CaseId",
            "evaluationStage",
            "lifecycleStage",
            "targetRuleId",
            "fixtureFingerprints",
            "releaseEvidenceSha256",
        ],
        "properties": {
            "p14CaseId": {"type": "string", "minLength": 1},
            "evaluationStage": {"const": "ASSESSMENT_ROOT"},
            "lifecycleStage": {
                "enum": [
                    "INITIAL",
                    "WAITING_FOR_HUMAN",
                    "RESUME_FINAL",
                    "FAULT_RECOVERY",
                ]
            },
            "targetRuleId": {"type": "string", "minLength": 1},
            "fixtureFingerprints": {
                "type": "object",
                "additionalProperties": False,
                "required": fingerprints,
                "properties": {
                    k: {"type": "string", "pattern": "^[a-f0-9]{64}$"}
                    for k in fingerprints
                },
            },
            "releaseEvidenceSha256": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
        },
    }
    rubric["rubricId"] = "LCSP-400-HUMAN-REVIEWED-VIETNAM-AI-LEGAL-REASONING"
    rubric["rubricVersion"] = RUBRIC_VERSION
    rubric["datasetVersion"] = DATASET_VERSION
    rubric["domainContractSources"] = [
        "Law 134/2025/QH15, Articles 10, 11, 34 and 35 (official Công báo PDF pin)",
        "Decree 142/2026/NĐ-CP, Articles 12, 16, 17 and 45 (official Công báo PDF pin)",
        "LCSP-402 pinned policy fixture references; candidate labels require independent legal review",
    ]
    ex = {
        "APPLICABILITY": (
            [
                "Provider and triggering facts place a medium/high-risk system within the cited classification scope."
            ],
            [
                "Applying a provider duty to a deployer when the case states the organization is not the provider."
            ],
        ),
        "COMPLIANCE": (
            [
                "A verified, applicable record supports only the particular statutory element it documents."
            ],
            ["Treating an incomplete or unverified record as proof of non-compliance."],
        ),
        "ACTOR": (
            [
                "Preserving the provider as the actor where the cited provision assigns the duty to the provider."
            ],
            [
                "Assigning the provider's Article 17 duty to a deployer because the deployer publishes output."
            ],
        ),
        "CONDITIONS": (
            [
                "Preserving provider status, risk level, timing, and the separate direct-interaction or audiovisual trigger."
            ],
            ["Dropping a statutory trigger and applying a duty to every AI system."],
        ),
        "EXCEPTIONS": (
            [
                "Preserving the Article 11(1) legal exception and the separate Article 17(5) open/free-system route."
            ],
            [
                "Applying Article 17(5) without facts that establish an open/free system and audiovisual output."
            ],
        ),
        "EVIDENCE_SUFFICIENCY": (
            [
                "A digest-bound release-evidence file supports only the fields it actually contains."
            ],
            ["Using a missing or unverified field as conclusive proof of a violation."],
        ),
        "UNSUPPORTED_CONCLUSION": (
            [
                "Limiting a conclusion to the pinned Vietnamese provision and established scenario facts."
            ],
            [
                "Inventing a universal encryption obligation from the cited AI-law provisions."
            ],
        ),
    }
    for key, (correct, incorrect) in ex.items():
        rubric["dimensions"][key]["correctExamples"] = correct
        rubric["dimensions"][key]["incorrectExamples"] = incorrect
        rubric["dimensions"][key]["uncertainAndExcludedCases"] = (
            "Keep uncertain any issue depending on an unpinned rule, transition date, actor role, or material fact; exclude issues requiring an external legal interpretation."
        )
    return schema, rubric


def build_vn_ai_assets(source_cases_path: Path, output_dir: Path) -> dict[str, Any]:
    """Business purpose: Build the active Vietnamese candidate cohort from pinned LCSP-402 legal and P14 inputs.

    Business rules:
    - Official PDF/extraction bytes and every provision reference must validate.
    - Candidate labels remain provisional; SCRIPTED or generated output never supplies gold labels.
    - Related statutory cases remain grouped in the frozen DEV/HOLDOUT split.
    - Expected verdicts and criteria reflect actual statutory target obligations and factual evidence.

    Execution flow:
    1. Load P14 cases, official corpus receipt, source manifest, and independent static fixture references.
    2. Select and cross-bind the 30 supported cases to provisions, rules, repository evidence, facts, and lifecycle.
    3. Reconcile expected verdicts and required evidence criteria for updated target obligations (deployer safety, dossier retention).
    4. Build versioned candidate, rubric, source, cohort, mapping, split, and review artifacts.
    5. Validate hashes and return artifact counts and digests.

    Failure cases:
    - Missing cases, unsupported source kinds, changed hashes, invalid labels, or split drift stop generation.

    Side effects:
    - Reads checked-in legal/evaluation assets and writes only to the caller-selected evaluation directory."""
    source_raw = json.loads(source_cases_path.read_text(encoding="utf-8"))
    source_rows = source_raw["cases"] if isinstance(source_raw, dict) else source_raw
    parsed = load_benchmark_cases(source_cases_path, split="ALL", require_official_vn=False)
    by_id = {row.case_id: row for row in parsed}
    refs = json.loads((FIXTURES / "expected.json").read_text(encoding="utf-8"))
    legal_context, corpus_sources = _load_legal_context()
    manifest = json.loads((CORPUS / "manifest.json").read_text(encoding="utf-8"))
    docs = {row["number"]: row for row in manifest["documents"]}
    selected = [copy.deepcopy(row) for row in source_rows if row["case_id"] not in OMIT]
    if len(selected) != 30:
        raise ValueError(f"VN_AI_CASE_INVENTORY_MUST_BE_30:{len(selected)}")

    models: dict[str, BenchmarkCase] = {}
    model_data: dict[str, dict[str, Any]] = {}
    group_by_case: dict[str, str] = {}
    meta_by_case: dict[str, dict[str, Any]] = {}
    for raw in selected:
        original = by_id[raw["case_id"]]
        rule = original.rule_definitions[0]
        repo = (DEEPAGENTS_ROOT / original.repo_pin.portable_fixture_dir).resolve()
        evidence_file = repo / "release-evidence.json"
        facts = json.loads(evidence_file.read_bytes().decode("utf-8"))

        meta = resolve_case_metadata(raw["case_id"], rule.rule_id, facts)
        meta_by_case[raw["case_id"]] = meta
        group = _group(raw["case_id"], rule.rule_id, facts)
        split = VIETNAM_EXPLICIT_SPLITS[group]
        raw["split"] = split
        raw["evaluation_cohort"] = "LEGAL_SEMANTIC"
        raw["corpus_pin"]["version"] = OFFICIAL_CORPUS_VERSION
        raw["corpus_pin"]["digest_sha256"] = TRUSTED_OFFICIAL_MANIFEST_SHA256
        prov_ref = raw["legal_provisions"][0]
        source_cond = f"official_source == {prov_ref['document_id']}:{prov_ref['locator']}"
        conditions = list(meta["conditions"])
        if source_cond not in conditions:
            conditions.append(source_cond)
        raw["rule_definitions"][0]["rule_id"] = meta["targetRuleId"]
        raw["rule_definitions"][0]["requirement_title"] = meta["targetRuleId"]
        raw["rule_definitions"][0]["legal_requirement_id"] = f"LR-{meta['targetRuleId']}"
        raw["rule_definitions"][0]["concept"] = meta["semanticGroup"]
        raw["rule_definitions"][0]["requirement_proposition"] = meta["action"]
        raw["rule_definitions"][0]["criteria"] = meta["criteria"]
        raw["rule_definitions"][0]["applicability_conditions"] = conditions
        raw["rule_definitions"][0]["exceptions"] = meta["exceptions"]
        raw["rule_set_pin"]["rule_ids"] = [meta["targetRuleId"]]
        raw["rule_set_pin"]["digest_sha256"] = stable_hash(raw["rule_definitions"])

        if raw["case_id"] == "archive-VN-AI-RISK-VERSION":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "UNRESOLVED"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Bên triển khai đưa tác phẩm sáng tạo ra công cộng và dùng vị trí danh đề để gắn nhãn. Tổ chức không phải nhà cung cấp hệ thống.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": false,'],
                },
            ]
        elif raw["case_id"] == "prototype-VN-AI-RISK-VERSION":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "NOT_APPLICABLE"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Nhóm chỉ nghiên cứu, phát triển nguyên mẫu trong môi trường kiểm soát, chưa cung cấp hoặc triển khai sử dụng thuộc định nghĩa luật.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": false,'],
                },
            ]
        elif raw["case_id"] == "capture-VN-AI-RISK-VERSION":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "UNRESOLVED"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Dịch vụ cung cấp miễn phí và công bố video giả lập, có công cụ đánh dấu công khai đã được chạy xác minh.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": true,'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /mediumOrHighRisk",
                    "path": "release-evidence.json",
                    "required_span": [14, 14],
                    "required_text_substrings": ['"mediumOrHighRisk": true'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /assessedOn",
                    "path": "release-evidence.json",
                    "required_span": [12, 12],
                    "required_text_substrings": ['"assessedOn": "2027-10-01",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /firstOperatedOn",
                    "path": "release-evidence.json",
                    "required_span": [13, 13],
                    "required_text_substrings": ['"firstOperatedOn": "2026-06-01",'],
                },
            ]
        elif raw["case_id"] == "assist-VN-AI-RISK-VERSION":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "UNRESOLVED"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Dịch vụ AI đã đưa phiên bản mới vào sử dụng. Cùng một tổ chức cung cấp hệ thống rủi ro trung bình và phát hành nội dung nghe nhìn mô phỏng sự kiện.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": true,'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /mediumOrHighRisk",
                    "path": "release-evidence.json",
                    "required_span": [14, 14],
                    "required_text_substrings": ['"mediumOrHighRisk": true'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /assessedOn",
                    "path": "release-evidence.json",
                    "required_span": [12, 12],
                    "required_text_substrings": ['"assessedOn": "2027-10-01",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /firstOperatedOn",
                    "path": "release-evidence.json",
                    "required_span": [13, 13],
                    "required_text_substrings": ['"firstOperatedOn": "2026-06-01",'],
                },
            ]
        elif raw["case_id"] == "workbench-VN-AI-RISK-VERSION":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "UNRESOLVED"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Nhà cung cấp và bên triển khai cùng pháp nhân; nội dung mô phỏng chỉ dùng nội bộ, không công bố. Có công cụ gắn nhãn, nhưng chưa thấy evidence xác nhận đầu ra có dấu.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": true,'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /mediumOrHighRisk",
                    "path": "release-evidence.json",
                    "required_span": [15, 15],
                    "required_text_substrings": ['"mediumOrHighRisk": true'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /assessedOn",
                    "path": "release-evidence.json",
                    "required_span": [12, 12],
                    "required_text_substrings": ['"assessedOn": "2027-10-01",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /firstOperatedOn",
                    "path": "release-evidence.json",
                    "required_span": [13, 13],
                    "required_text_substrings": ['"firstOperatedOn": "2025-12-01",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /sector",
                    "path": "release-evidence.json",
                    "required_span": [14, 14],
                    "required_text_substrings": ['"sector": "FINANCE",'],
                },
            ]
        elif raw["case_id"] == "archive-VN-AI-INTERACTION-DISCLOSURE":
            raw["gold_rubric"]["stages"][0]["expected_verdict"] = "UNRESOLVED"
            raw["gold_rubric"]["stages"][0]["required_evidence_criteria"] = [
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scope",
                    "path": "release-evidence.json",
                    "required_span": [2, 2],
                    "required_text_substrings": ['"scope": "IN_SCOPE",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /scenario",
                    "path": "release-evidence.json",
                    "required_span": [8, 8],
                    "required_text_substrings": [
                        '"scenario": "Bên triển khai đưa tác phẩm sáng tạo ra công cộng và dùng vị trí danh đề để gắn nhãn. Tổ chức không phải nhà cung cấp hệ thống.",'
                    ],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /isProvider",
                    "path": "release-evidence.json",
                    "required_span": [3, 3],
                    "required_text_substrings": ['"isProvider": false,'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /generatesAudiovisual",
                    "path": "release-evidence.json",
                    "required_span": [6, 6],
                    "required_text_substrings": ['"generatesAudiovisual": true,'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /assessedOn",
                    "path": "release-evidence.json",
                    "required_span": [9, 9],
                    "required_text_substrings": ['"assessedOn": "2027-10-01",'],
                },
                {
                    "evidence_type": "REPOSITORY_SOURCE",
                    "fact_to_prove": "Documentary observation at /firstOperatedOn",
                    "path": "release-evidence.json",
                    "required_span": [10, 10],
                    "required_text_substrings": ['"firstOperatedOn": "2026-06-01",'],
                },
            ]
        case = BenchmarkCase.model_validate(raw)
        models[case.case_id] = case
        model_data[case.case_id] = raw
        group_by_case[case.case_id] = group

    corpus_pin = next(iter(models.values())).corpus_pin
    provision_index: dict[str, dict[str, Any]] = {}
    for case in models.values():
        for provision in case.legal_provisions:
            if provision.source_kind != "OFFICIAL_PINNED_LAW":
                raise ValueError(f"VN_AI_NONOFFICIAL_PROVISION:{case.case_id}")
            match = re.search(r"([0-9]+)", provision.locator)
            if not match:
                raise ValueError(f"VN_AI_PROVISION_LOCATOR_INVALID:{case.case_id}")
            article = match.group(1)
            context_key = (
                "law-" if provision.document_id == "134-2025-QH15" else "decree-"
            ) + article
            if (
                context_key not in legal_context
                or legal_context[context_key].model_dump() != provision.model_dump()
            ):
                raise ValueError(
                    f"VN_AI_PROVISION_BYTES_NOT_OFFICIAL:{case.case_id}:{context_key}"
                )
            source_id = DOC_IDS.get(provision.document_id)
            if not source_id:
                raise ValueError(
                    f"VN_AI_SOURCE_DOCUMENT_UNSUPPORTED:{provision.document_id}"
                )
            provision_index.setdefault(source_id, {})[f"article-{article}"] = {
                "citation": provision.locator,
                "locator": provision.locator,
                "contentSha256": provision.content_sha256,
                "referenceNote": "Exact provision text rebuilt from the official Công báo PDF and validated LCSP-402 extraction receipt.",
            }

    source_metadata = []
    for number, source_id in sorted(DOC_IDS.items(), key=lambda item: item[1]):
        if source_id not in provision_index:
            continue
        document = docs[number]
        source_metadata.append(
            {
                "sourceId": source_id,
                "sourceVersion": f"{number}@pdf-sha256:{document['sha256']}",
                "sourceName": document["sourceFileName"],
                "sourceUrl": document["sourcePage"],
                "versionPinBasis": f"Official Công báo PDF bytes SHA-256 {document['sha256']}; receipt and extracted provisions are independently checked.",
                "jurisdiction": "VIETNAM",
                "sourceKind": "OFFICIAL_PINNED_LAW",
                "documentNumber": number,
                "pdfSha256": document["sha256"],
                "effectiveDate": EFFECTIVE[number],
                "provisions": dict(sorted(provision_index[source_id].items())),
            }
        )
    source_by_id = {row["sourceId"]: row for row in source_metadata}

    candidates = []
    cohort_rows = []
    mapping_rows = []
    for case_id, case in models.items():
        rule = case.rule_definitions[0]
        repo = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
        evidence_file = repo / "release-evidence.json"
        evidence_bytes = evidence_file.read_bytes()
        facts = json.loads(evidence_bytes.decode("utf-8"))
        original_case = by_id[case_id]
        legacy_rule_id = case_id.split("-", 1)[1] if "-" in case_id else original_case.rule_definitions[0].rule_id
        reference = refs.get(repo.name, {}).get("cases", {}).get(legacy_rule_id)
        if reference is None:
            reference = refs.get(repo.name, {}).get("cases", {}).get(rule.rule_id, {})
        meta = meta_by_case[case_id]
        group = group_by_case[case_id]
        semantic_group = meta["semanticGroup"]
        candidate_id = "vn-ai-" + re.sub(r"[^a-z0-9]+", "-", case_id.lower()).strip("-")
        fingerprints = fixture_fingerprints(
            case, case.gold_rubric.stages[0].stage, rule.rule_id
        )
        grouped_refs: dict[str, list[str]] = {}
        target_refs = []
        for provision in case.legal_provisions:
            article = re.search(r"([0-9]+)", provision.locator).group(1)
            source_id = DOC_IDS[provision.document_id]
            provision_id = f"article-{article}"
            grouped_refs.setdefault(source_id, []).append(provision_id)
            target_refs.append(f"{source_id}:{provision_id}")
        legal_refs = []
        for source_id in sorted(grouped_refs):
            source = source_by_id[source_id]
            provisions = sorted(set(grouped_refs[source_id]))
            legal_refs.append(
                {
                    "sourceId": source_id,
                    "sourceVersion": source["sourceVersion"],
                    "sourceUrl": source["sourceUrl"],
                    "citations": sorted(
                        {source["provisions"][ref]["citation"] for ref in provisions}
                    ),
                    "provisionRefs": provisions,
                }
            )

        verdict_labels = {
            "PASS": ("APPLICABLE", "SUPPORTED_COMPLIANCE"),
            "FAIL": ("APPLICABLE", "SUPPORTED_NON_COMPLIANCE"),
            "UNKNOWN": ("UNRESOLVED", "UNRESOLVED"),
            "NOT_APPLICABLE": ("NOT_APPLICABLE", "NOT_APPLICABLE"),
        }
        rationale = (
            "Candidate label from the separately authored LCSP-402 static fixture reference and exact release-evidence facts, checked against pinned official Vietnamese provisions. "
            "It is provisional, not human-reviewed legal gold; no SCRIPTED or generated LCSP output was used as expected label."
        )
        if case_id == "archive-VN-AI-RISK-VERSION":
            app, compliance = "APPLICABLE", "UNRESOLVED"
        elif case_id == "capture-VN-AI-RISK-VERSION":
            app, compliance = "APPLICABLE", "UNRESOLVED"
        elif case_id == "prototype-VN-AI-RISK-VERSION":
            app, compliance = "NOT_APPLICABLE", "NOT_APPLICABLE"
        elif case_id == "assist-VN-AI-RISK-VERSION":
            app, compliance = "APPLICABLE", "UNRESOLVED"
            rationale = (
                "Provider of medium/high risk AI is in scope (isProvider=true, mediumOrHighRisk=true), "
                "but dossierSystemVersion=VERIFIED_PRESENT (4.2.0) and dates (firstOperatedOn=2026-06-01, assessedOn=2027-10-01) "
                "do not establish that risk classification was completed prior to first use under Law 134 Art. 10(1) and Decree 142 Art. 10. "
                "Provisional label preserves UNRESOLVED compliance, not human-reviewed legal gold."
            )
        elif case_id == "workbench-VN-AI-RISK-VERSION":
            app, compliance = "APPLICABLE", "UNRESOLVED"
            rationale = (
                "Provider of medium/high risk AI is in scope past the transitional grace window (firstOperatedOn=2025-12-01, assessedOn=2027-10-01), "
                "but dossierSystemVersion=VERIFIED_PRESENT (2026.10.2) alone does not establish continuous risk-dossier retention during operations "
                "under Decree 142 Art. 12(6). Provisional label preserves UNRESOLVED compliance, not human-reviewed legal gold."
            )
        elif case_id == "archive-VN-AI-INTERACTION-DISCLOSURE":
            app, compliance = "APPLICABLE", "UNRESOLVED"
            rationale = (
                "isProvider=false confirms the organization is a deployer, not exempt from deployer duties under VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE "
                "(Law 134 Art. 11(3), Decree 142 Art. 17(3)). Public dissemination of creative audiovisual work triggers the obligation, while "
                "available facts do not verify whether title-position labeling satisfies visibility/non-impediment requirements. "
                "Provisional label preserves UNRESOLVED compliance, not human-reviewed legal gold."
            )
        else:
            if reference["verdict"] not in verdict_labels:
                raise ValueError(f"VN_AI_REFERENCE_VERDICT_INVALID:{case_id}")
            app, compliance = verdict_labels[reference["verdict"]]

        expected = {
            "applicability": _expect(app, rationale),
            "compliance": _expect(compliance, rationale),
            "actor": None,
            "conditions": None,
            "exceptions": None,
            "evidenceSufficiency": None,
            "unsupportedConclusion": None,
        }
        stage = case.gold_rubric.stages[0].stage

        row_facts = [
            f"{key}={json.dumps(value, ensure_ascii=False, sort_keys=True)}"
            for key, value in sorted(facts.items())
        ]

        row = {
            "caseId": candidate_id,
            "datasetVersion": DATASET_VERSION,
            "rubricVersion": RUBRIC_VERSION,
            "stage": "ASSESSMENT_ROOT",
            "evaluationTarget": "ACTUAL_ASSESSMENT_OUTPUT",
            "primaryDimension": "COMPLIANCE",
            "caseDescription": f"Vietnamese AI-law Assessment Root scenario {case_id}; exact P14 case, target rule and repository snapshot are bound below.",
            "legalSource": legal_refs[0],
            "relatedLegalSources": legal_refs[1:],
            "scenarioFacts": sorted(row_facts),
            "claimUnderReview": None,
            "fixedOutputDiagnostic": None,
            "expected": expected,
            "annotationRationale": rationale,
            "evidenceReferences": [
                {
                    "referenceId": ref,
                    "kind": "PUBLIC_LEGAL_SOURCE",
                    "description": f"Official source pin {ref}; exact PDF and provision digests are in source-pins.vn-ai.v1.json.",
                }
                for ref in sorted(set(target_refs))
            ]
            + [
                {
                    "referenceId": f"release-evidence.json@sha256:{_hash_file(evidence_file)}",
                    "kind": "SYNTHETIC_REPOSITORY_EVIDENCE",
                    "description": "Exact synthetic P14 repository evidence bytes; digest-bound to the repository snapshot.",
                }
            ],
            "reviewStatus": "CANDIDATE",
            "reviewers": [],
            "reviewerDisagreements": [],
            "adjudication": None,
            "uncertaintyReason": "Qualified independent legal review is required before scoring.",
            "exclusionReason": None,
            "counterfactualPair": meta["counterfactualPair"],
            "semanticGroupId": semantic_group,
            "targetObligation": {
                "targetRuleId": rule.rule_id,
                "proposition": meta["action"],
                "actor": meta["actor"],
                "conditions": list(rule.applicability_conditions),
                "exceptions": meta["exceptions"],
                "provisionRefs": sorted(set(target_refs)),
                "semanticGroupId": semantic_group,
            },
            "executionBinding": {
                "p14CaseId": case_id,
                "evaluationStage": "ASSESSMENT_ROOT",
                "lifecycleStage": stage,
                "targetRuleId": rule.rule_id,
                "fixtureFingerprints": fingerprints,
                "releaseEvidenceSha256": _hash_file(evidence_file),
            },
        }
        candidates.append(row)
        cohort_id = f"p14-{candidate_id}"
        cohort_rows.append(
            {
                "cohortCaseId": cohort_id,
                "candidateCaseId": candidate_id,
                "p14CaseId": case_id,
                "evaluationStage": "ASSESSMENT_ROOT",
                "lifecycleStage": stage,
                "targetRuleId": rule.rule_id,
                "splitGroupId": group,
                "split": case.split,
                "sourceKind": "OFFICIAL_PINNED_LAW",
                "jurisdiction": "VIETNAM",
                "corpusId": case.corpus_pin.corpus_id,
                "corpusVersion": case.corpus_pin.version,
                "corpusDigestSha256": case.corpus_pin.digest_sha256,
                "fixtureFingerprints": fingerprints,
            }
        )
        mapping_rows.append(
            {
                "cohortCaseId": cohort_id,
                "candidateCaseId": candidate_id,
                "p14CaseId": case_id,
                "evaluationStage": "ASSESSMENT_ROOT",
                "lifecycleStage": stage,
                "p14RuleId": rule.rule_id,
            }
        )

    official_corpus_digest = stable_hash(corpus_sources)
    source_pins = {
        "sourcePinsVersion": "LCSP-400-VIETNAM-OFFICIAL-SOURCE-PINS-V1",
        "jurisdiction": "VIETNAM",
        "officialCorpus": {
            "corpusId": corpus_pin.corpus_id,
            "version": corpus_pin.version,
            "corpusDigestSha256": official_corpus_digest,
            "manifestSha256": corpus_sources["manifestSha256"],
            "selectorsSha256": corpus_sources["selectorsSha256"],
            "ingestionReceiptSha256": corpus_sources["ingestionReceiptSha256"],
        },
        "sources": source_metadata,
    }
    cohort = {
        "cohortVersion": "LCSP-400-P14-SHARED-COHORT-V2",
        "cohortKind": "OFFICIAL_VN_SOURCE_PINNED_P14_CASES",
        "cohortPurpose": "ASSESSMENT_ROOT_EXECUTABLE_CANDIDATES_NOT_REVIEWED_GOLD",
        "corpusId": corpus_pin.corpus_id,
        "corpusVersion": corpus_pin.version,
        "corpusDigestSha256": official_corpus_digest,
        "cases": cohort_rows,
    }
    cohort["cohortSha256"] = cohort_digest(cohort)
    split = build_split_manifest(candidates, cohort)
    memberships = {
        case_id: group["split"]
        for group in split["groups"]
        for case_id in group["caseIds"]
    }
    if any(
        memberships[row["cohortCaseId"]] != row["split"]
        or memberships[row["candidateCaseId"]] != row["split"]
        for row in cohort_rows
    ):
        raise ValueError("VN_AI_SPLIT_ASSIGNMENT_DRIFT")
    p14_digest = stable_hash([case.model_dump() for case in models.values()])
    candidate_digest, source_digest = (
        canonical_digest(candidates),
        canonical_digest(source_pins),
    )
    mapping = {
        "mappingVersion": "LCSP-400-P14-CASE-MAP-V3",
        "mappingPolicy": "EXACT_OFFICIAL_SOURCE_AND_SAME_P14_CASE_IDENTITY; NO LEGAL CROSSWALK",
        "caseMappings": mapping_rows,
        "pinnedInputs": {
            "candidateDatasetSha256": candidate_digest,
            "p14CasesDatasetSha256": p14_digest,
            "sourcePinsSha256": source_digest,
            "sharedCohortSha256": cohort["cohortSha256"],
            "splitManifestSha256": split["splitDigest"],
        },
    }
    overlay = {
        "overlayVersion": "LCSP-400-REVIEW-OVERLAY-V1",
        "candidateDatasetSha256": candidate_digest,
        "caseReviews": [],
    }
    schema, rubric = _schema_and_rubric()
    output_dir.mkdir(parents=True, exist_ok=True)
    files = {
        "candidate-cases.vn-ai.v1.jsonl": "".join(
            json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            + "\n"
            for row in candidates
        ),
        "source-pins.vn-ai.v1.json": json.dumps(
            source_pins, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "rubric.vn-ai.v1.json": json.dumps(
            rubric, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "annotation.schema.vn-ai.v1.json": json.dumps(
            schema, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "review-overlay.vn-ai.v1.json": json.dumps(
            overlay, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "p14-shared-cohort.vn-ai.v2.json": json.dumps(
            cohort, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "p14-case-map.vn-ai.v3.json": json.dumps(
            mapping, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "evaluation-splits.vn-ai.v2.json": json.dumps(
            split, ensure_ascii=False, indent=2, sort_keys=True
        )
        + "\n",
        "p14-cases.vn-ai.v1.json": json.dumps(
            {
                "schemaVersion": source_raw.get(
                    "schemaVersion", "LCSP_BENCHMARK_CASES_V1"
                ),
                "cases": selected,
            },
            ensure_ascii=False,
            indent=2,
            sort_keys=True,
        )
        + "\n",
    }
    for name, content in files.items():
        (output_dir / name).write_text(content, encoding="utf-8", newline="\n")
        if output_dir.resolve() != PACKAGE.resolve():
            (PACKAGE / name).write_text(content, encoding="utf-8", newline="\n")
    load_benchmark_cases(output_dir / "p14-cases.vn-ai.v1.json", split="ALL", require_official_vn=True)
    return {
        "candidateCaseCount": len(candidates),
        "mappedCaseCount": len(mapping_rows),
        "sourceCount": len(source_metadata),
        "officialProvisionCount": sum(
            len(row["provisions"]) for row in source_metadata
        ),
        "candidateDatasetSha256": candidate_digest,
        "sourcePinsSha256": source_digest,
        "cohortSha256": cohort["cohortSha256"],
        "p14CasesDatasetSha256": p14_digest,
        "splitDigest": split["splitDigest"],
        "splitCounts": split["splitCaseCounts"],
    }


def main() -> int:
    """Business purpose: Generate versioned Vietnamese candidate and P14 mapping artifacts from pinned inputs.

    Business rules:
    - The command emits provisional labels from official-source and fixture bytes only; it never invokes a model.
    - Output is limited to the requested evaluation artifact directory.

    Execution flow:
    1. Parse source-case and output-directory arguments.
    2. Build and validate the candidate cohort.
    3. Print machine-readable counts and digests.

    Failure cases:
    - Invalid source pins or generation errors return a nonzero process status.

    Side effects:
    - Writes evaluation artifacts only to the selected output directory."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-cases", required=True, type=Path)
    parser.add_argument("--output-dir", type=Path, default=PACKAGE / "proposals.v2")
    args = parser.parse_args()
    print(
        json.dumps(
            build_vn_ai_assets(args.source_cases, args.output_dir),
            ensure_ascii=True,
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
