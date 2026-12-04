import { AssessmentTranscript } from "@/features/workspace/components/organisms/assessment-transcript";
import type { AssessmentHumanRequestView } from "@lcsp/contracts/assessment-domain";
import type { ReactNode } from "react";
import {
  CONVERSATION_TURN_KINDS,
  type ConversationProjection,
  type ConversationTurn,
} from "../../types/conversation.types";
import type { StructuredAnswer } from "../../types/structured-answer.types";
import { copy } from "../../utils/conversation-copy";
import { ConversationAnswerTurn } from "../molecules/conversation-answer-turn";
import { ConversationCompletionTurn } from "../molecules/conversation-completion-turn";
import { ConversationDecisionTurn } from "../molecules/conversation-decision-turn";
import { ConversationNoticeTurn } from "../molecules/conversation-notice-turn";
import { ConversationOpeningTurn } from "../molecules/conversation-opening-turn";
import { ConversationQuestionTurn } from "../molecules/conversation-question-turn";
import { ConversationWorkTurn } from "../molecules/conversation-work-turn";
import { ConversationOutputTimeline } from "../molecules/conversation-output-timeline";

type AssessmentConversationProps = {
  assessmentId?: string | null;
  projection: ConversationProjection;
  answerPending: boolean;
  answerFailed: boolean;
  answerStaleConflict?: boolean;
  onAnswer: (
    answer: StructuredAnswer,
    request: AssessmentHumanRequestView,
  ) => void;
  submittingRequestId?: string | null;
  failedRequestId?: string | null;
  staleConflictRequestId?: string | null;
  /** Rendered after the last turn inside the scroll area (e.g. a load error). */
  footer?: ReactNode;
  intro?: ReactNode;
  targetRequestId?: string;
  /** The live audit tab presents published output and repository actions as a timeline. */
  outputTimeline?: boolean;
};

/**
 * THE conversation: the single chronological authority of an assessment. Every user-visible
 * activity, question, answer, decision and completion renders here, exactly once, from the one
 * projection; no other surface renders the timeline.
 */
export function AssessmentConversation({
  assessmentId,
  projection,
  answerPending,
  answerFailed,
  answerStaleConflict,
  onAnswer,
  submittingRequestId,
  failedRequestId,
  staleConflictRequestId,
  footer,
  intro,
  targetRequestId,
  outputTimeline = false,
}: AssessmentConversationProps) {
  return (
    <AssessmentTranscript
      ariaLabel={copy("transcriptLabel")}
      autoScrollKey={targetRequestId ? undefined : projection.followKey}
      live="off"
    >
      {intro}
      {/* The focused tab skips the opening banner and preserves interactive user turns. */}
      {projection.turns
        .filter(
          (turn) =>
            !outputTimeline || turn.kind !== CONVERSATION_TURN_KINDS.OPENING,
        )
        .map((turn) => (
          <div key={turn.id} data-turn-kind={turn.kind}>
            {renderTurn(turn, {
              assessmentId,
              answerPending,
              answerFailed,
              answerStaleConflict,
              submittingRequestId,
              failedRequestId,
              staleConflictRequestId,
              onAnswer,
              outputTimeline,
            })}
          </div>
        ))}
      {footer}
    </AssessmentTranscript>
  );
}

function renderTurn(
  turn: ConversationTurn,
  context: {
    assessmentId?: string | null;
    answerPending: boolean;
    answerFailed: boolean;
    answerStaleConflict?: boolean;
    submittingRequestId?: string | null;
    failedRequestId?: string | null;
    staleConflictRequestId?: string | null;
    outputTimeline: boolean;
    onAnswer: (
      answer: StructuredAnswer,
      request: AssessmentHumanRequestView,
    ) => void;
  },
) {
  switch (turn.kind) {
    case CONVERSATION_TURN_KINDS.OPENING:
      return <ConversationOpeningTurn turn={turn} />;
    case CONVERSATION_TURN_KINDS.WORK:
      return context.outputTimeline ? (
        <ConversationOutputTimeline turn={turn} />
      ) : (
        <ConversationWorkTurn turn={turn} />
      );
    case CONVERSATION_TURN_KINDS.QUESTION:
      return (
        <ConversationQuestionTurn
          turn={turn}
          assessmentId={context.assessmentId}
          pending={
            context.submittingRequestId
              ? context.submittingRequestId === turn.request.requestId
              : context.answerPending
          }
          failed={
            context.failedRequestId
              ? context.failedRequestId === turn.request.requestId
              : context.answerFailed
          }
          staleConflict={
            context.staleConflictRequestId
              ? context.staleConflictRequestId === turn.request.requestId
              : context.answerStaleConflict
          }
          onAnswer={(answer) => context.onAnswer(answer, turn.request)}
        />
      );
    case CONVERSATION_TURN_KINDS.ANSWER:
      return <ConversationAnswerTurn turn={turn} />;
    case CONVERSATION_TURN_KINDS.DECISION:
      return <ConversationDecisionTurn turn={turn} />;
    case CONVERSATION_TURN_KINDS.NOTICE:
      return <ConversationNoticeTurn turn={turn} />;
    case CONVERSATION_TURN_KINDS.COMPLETION:
      return <ConversationCompletionTurn turn={turn} />;
  }
}
