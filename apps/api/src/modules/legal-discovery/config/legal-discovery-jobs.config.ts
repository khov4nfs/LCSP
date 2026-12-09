import {
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
  type LegalDiscoveryJobKind,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

import type { LegalDiscoveryConfig } from "../../../config/config.types.js";

/**
 * The scheduled jobs, the configuration key that switches and times each one, and whether the source can do
 * the job at all (Công báo shows no legal effect to re-check; VBPL has no listing to discover from).
 */
export const LEGAL_DISCOVERY_JOB_DEFINITIONS: ReadonlyArray<{
  configKey: keyof LegalDiscoveryConfig["jobs"];
  source: LegalDiscoverySource;
  jobKind: LegalDiscoveryJobKind;
  supported: boolean;
}> = [
  {
    configKey: "congBaoDiscover",
    source: LEGAL_DISCOVERY_SOURCES.congBao,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
    supported: true,
  },
  {
    configKey: "congBaoCheckLibrary",
    source: LEGAL_DISCOVERY_SOURCES.congBao,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
    supported: false,
  },
  {
    configKey: "vbplDiscover",
    source: LEGAL_DISCOVERY_SOURCES.vbpl,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
    supported: false,
  },
  {
    configKey: "vbplCheckLibrary",
    source: LEGAL_DISCOVERY_SOURCES.vbpl,
    jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
    supported: true,
  },
];
