
// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";
import type { ReactNode } from "react";

import type { LegalRuleHumanExchange } from "../../types/legal-rule-output.types";
import { copy } from "../../utils/conversation-copy";

function Step({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className="border-l-2 border-brand/30 pl-3">
      <p className="font-medium text-foreground">{revealHiddenText(label)}</p>
      <div className="mt-0.5 text-muted-foreground">{children}</div>
    </li>
  );
}

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="flex list-disc flex-col gap-0.5 pl-4">
      {lines.map((line, index) => (
        <li key={`${line}:${index}`}>{revealHiddenText(line)}</li>
      ))}
    </ul>
  );
}

/**
 * Business purpose: Let the customer follow one question from why it was asked to what they answered.
 * Business rules: Steps appear in order; empty steps are omitted; selected hidden controls appear as Unicode labels while source data is preserved.
 * Execution flow: 1. Question. 2. What was missing and what the system had checked. 3. What the answer decides. 4. The reply.
 * Failure cases: A missing reply is stated as not recorded rather than left blank.
 * Side effects: Render only.
 */
export function HumanAnswerExchange({
  exchange,
}: {
  exchange: LegalRuleHumanExchange;
}) {
  return (
    <ol data-slot="human-answer-exchange" className="flex flex-col gap-2.5 text-xs">
      <Step label={copy("decision.exchange.question")}>
        <p className="text-sm font-medium text-foreground">{revealHiddenText(exchange.question)}</p>
      </Step>
      {exchange.neededFact ? (
        <Step label={copy("decision.exchange.neededFact")}>{revealHiddenText(exchange.neededFact)}</Step>
      ) : null}
      {exchange.checked.length > 0 ? (
        <Step label={copy("decision.exchange.checked")}>
          <Lines lines={exchange.checked} />
        </Step>
      ) : null}
      {exchange.impact.length > 0 ? (
        <Step label={copy("decision.exchange.impact")}>
          <Lines lines={exchange.impact} />
        </Step>
      ) : null}
      <Step label={copy("decision.exchange.answer")}>
        <p className="text-sm font-medium text-foreground">
          {revealHiddenText(exchange.answer ?? copy("decision.exchange.noAnswer"))}
        </p>
      </Step>
    </ol>
  );
}
