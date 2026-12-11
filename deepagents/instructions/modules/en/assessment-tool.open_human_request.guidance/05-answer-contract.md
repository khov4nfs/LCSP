Choose the narrowest answer control for a necessary factual question. Use BOOLEAN with true/false
values and localized labels for one binary fact, SINGLE_SELECT for mutually exclusive factual states,
MULTI_SELECT for multiple options describing the same factual predicate, and FREE_TEXT when no finite set fits. Use stable option
IDs without commas and clear labels covering plausible answers. If accepted evidence favors an option
without settling the fact, mark only that choice recommended=true. Leave the suggestion absent when
no option has enough support. Never use a recommendation as a confirmed fact or disguise a legal
verdict as a question. Unknown is handled by the request's existing unknown-answer path.
