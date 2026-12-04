import type { NotificationListResponse } from "@lcsp/contracts/notifications";
import { Inject } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import {
  NOTIFICATIONS_REPOSITORY,
  type NotificationsRepository,
} from "../../ports/persistence/notifications.repository.port.js";
import { ListNotificationsQuery } from "./list-notifications.query.js";

@QueryHandler(ListNotificationsQuery)
export class ListNotificationsHandler implements IQueryHandler<ListNotificationsQuery> {
  constructor(
    @Inject(NOTIFICATIONS_REPOSITORY)
    private readonly repository: NotificationsRepository,
  ) {}

  /**
   * Business purpose: Retrieve paginated HITL notifications belonging strictly to the authenticated customer owner.
   *
   * Business rules:
   * - Owner scope (`ownerId`) is mandatory and prevents cross-user notification reads.
   * - Supports bounded pagination (`limit`/`offset`) and optional `unreadOnly`/`resolutionState` filtering.
   *
   * Execution flow:
   * 1. Delegate owner-scoped listing to `NotificationsRepository.listForOwner`.
   *
   * Failure cases:
   * - Database or contract validation errors propagate through the standard problem filter.
   *
   * Side effects:
   * - Read-only PostgreSQL query.
   */
  async execute(
    input: ListNotificationsQuery,
  ): Promise<NotificationListResponse> {
    return this.repository.listForOwner(input.ownerId, input.query);
  }
}
