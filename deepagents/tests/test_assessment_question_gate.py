"""Questions a live run really sent: each only repeated the legal condition back to the customer."""

import pytest

from assessment_root.fact_resolution import evaluate_hitl_necessity

PUBLIC_SERVICE = "Hệ thống trí tuệ nhân tạo phục vụ hoạt động quản lý nhà nước hoặc cung cấp dịch vụ công (phạm vi áp dụng theo Điều 1 khoản 2 Thông tư)"
PROVIDER = "Chủ thể là nhà cung cấp hệ thống AI (tổ chức, cá nhân đưa hệ thống AI ra thị trường hoặc đưa vào sử dụng dưới tên, thương hiệu hoặc nhãn hiệu của mình, dù tự phát triển hay do bên thứ ba phát triển)"
HIGH_RISK = "Hệ thống AI có rủi ro cao theo Điều 9 khoản 1 điểm a Luật AI (có thể gây thiệt hại đáng kể đến tính mạng, sức khỏe, quyền và lợi ích hợp pháp của tổ chức, cá nhân)"


def _evaluate(question: str, anchor: str):
    return evaluate_hitl_necessity(
        question=question,
        unresolved_fact=question,
        decision_impact=["Quyết định phạm vi áp dụng"],
        resolution_attempts=["Đã đọc tài liệu sản phẩm"],
        condition_ref={"kind": "APPLICABILITY_CONDITION"},
        authoritative_anchors=(anchor,),
    )


@pytest.mark.parametrize(
    ("question", "anchor"),
    [
        ("Quy trình AI trong sản phẩm có được thiết kế để hỗ trợ cơ quan nhà nước thực hiện quản lý nhà nước hoặc cung cấp dịch vụ công không?", PUBLIC_SERVICE),
        ("Tổ chức chịu trách nhiệm có đưa hệ thống này ra thị trường hoặc đưa vào sử dụng dưới tên, thương hiệu hoặc nhãn hiệu của mình không?", PROVIDER),
        ("Đầu ra hoặc hành động của AI có thể gây thiệt hại đáng kể đến tính mạng, sức khỏe hoặc lợi ích công cộng không?", HIGH_RISK),
        ("Could a wrong answer cause significant harm to anyone?", HIGH_RISK),
    ],
)
def test_customer_is_never_asked_to_judge_the_legal_condition(question, anchor):
    result = _evaluate(question, anchor)

    assert (result.allow_hitl, result.code) == (False, "AUDIT_JUDGMENT_REQUIRES_ROOT")


def test_a_plain_business_question_is_still_allowed():
    result = _evaluate("Những ai trong công ty bạn dùng kết quả của công cụ này, và cho công việc gì?", PUBLIC_SERVICE)

    assert result.allow_hitl is True


@pytest.mark.parametrize(
    "question",
    [
        "Do you consider your system to be a high-risk AI system?",
        "In your opinion, could the output cause harm to anyone's life, health or rights?",
        "Would you classify this service as a public service?",
        "Is your company a provider of AI systems under the law?",
        "Please confirm that the system is not high-risk.",
        "Does your application qualify as a high-risk system?",
        "Is the system subject to the AI law?",
        "Theo bạn, hệ thống này có rủi ro cao không?",
        "Bạn có cho rằng hệ thống gây thiệt hại đáng kể không?",
        "Hệ thống của bạn có thuộc phạm vi điều chỉnh của luật không?",
        "Bạn có phải là nhà cung cấp hệ thống AI theo luật không?",
        "Bạn có đồng ý với kết luận này không?",
    ],
)
def test_opinion_classification_and_confirmation_questions_are_refused(question):
    result = _evaluate(question, PUBLIC_SERVICE)

    assert (result.allow_hitl, result.code) == (False, "AUDIT_JUDGMENT_REQUIRES_ROOT")
    assert "Assumption:" in result.reason


@pytest.mark.parametrize(
    "question",
    [
        "Which teams in your company use this tool's output, and for which work?",
        "Hệ thống được triển khai cho những nhóm người dùng nào, ở nước nào?",
        "Who reviews the AI recommendation before it is applied in your live process?",
    ],
)
def test_plain_business_facts_are_still_asked(question):
    assert _evaluate(question, PUBLIC_SERVICE).allow_hitl is True
