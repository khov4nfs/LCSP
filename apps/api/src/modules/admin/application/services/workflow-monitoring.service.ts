import { Injectable } from "@nestjs/common";
import { defer, from, timer, exhaustMap, map, shareReplay } from "rxjs";
import { WorkflowMonitoringReader } from "../../infrastructure/persistence/workflow-monitoring.reader.js";

// One sampling subscription per API process, shared by all active Admin viewers.
@Injectable()
export class WorkflowMonitoringService {
  readonly stream = defer(() => timer(0, 1000)).pipe(
    exhaustMap(() => from(this.reader.read())),
    map((snapshot) => ({ snapshot })),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  constructor(private readonly reader: WorkflowMonitoringReader) {}
}
