# ENTRY unresolved destinations

Extraction complete for all ENTRY rows (R019-R044; R043 skipped as REFERENCE_ONLY).

- Frame 15 (workspace home; name not visible; no matrix label starts with '15 '; candidate R006 '106 Overview' not asserted): the only UNRESOLVED_IN_SCOPE entries are in R019, R020, R021 (extracted in the first pass, left unchanged). Rows R022-R042 and R044 record frame 15 as OUT_OF_SCOPE_MODULE per the shared convention ("workspace home (frame 15)"). The merge step should normalise R019-R021 to the same convention.

No other unresolved in-scope destinations. All other encoded destinations are 15, 17, 25, 28, 29 (out of scope) or 18, 24, 27 (resolve to R019, R051, R091).
