import {
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
  type LegalDiscoveryJobKind,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

import type { LegalDiscoveryConfig } from "../../../config/config.types.js";

/** The scheduled jobs and the configuration key that switches and times each one. */
export const LEGAL_DISCOVERY_JOB_DEFINITIONS: ReadonlyArray<{
  configKey: keyof LegalDiscoveryConfig["jobs"];
  source: LegalDiscoverySource;
  jobKind: LegalDiscoveryJobKind;
}> = [
  {
    configKey: "congBaoDiscover",
    source: LEGAL_DISCOVERY_SOURCES.congBao,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
  },
  {
    configKey: "congBaoCheckLibrary",
    source: LEGAL_DISCOVERY_SOURCES.congBao,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
  },
  {
    configKey: "vbplDiscover",
    source: LEGAL_DISCOVERY_SOURCES.vbpl,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
  },
  {
    configKey: "vbplCheckLibrary",
    source: LEGAL_DISCOVERY_SOURCES.vbpl,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
  },
];
