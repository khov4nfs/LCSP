"use client";

import { use, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { MessageKey } from "@lcsp/i18n";
import {
  ADMIN_ACCOUNT_ERRORS,
  ADMIN_ACCOUNT_OPERATIONS,
} from "@lcsp/contracts/auth";
import { accountMutationErrorKey } from "@/features/admin/config/account-mutation-error";

import { Skeleton } from "@/components/ui/skeleton";
import { AdminUserIdentityHero } from "@/features/admin/components/molecules/admin-user-identity-hero";
import { AdminAccountDetailsCard } from "@/features/admin/components/organisms/admin-account-details-card";
import { AdminAdministrativeActionsCard } from "@/features/admin/components/organisms/admin-administrative-actions-card";
import { AdminUsageSummary } from "@/features/admin/components/organisms/admin-usage-summary";
import { AdminRecentAssessmentCard } from "@/features/admin/components/molecules/admin-recent-assessment-card";
import { AdminSuspendModal } from "@/features/admin/components/organisms/admin-suspend-modal";
import {
  useAdminSuspendUserMutation,
  useAdminRestoreUserMutation,
  useAdminUserDetailQuery,
} from "@/lib/api/admin-users-queries";
import { formatLocaleDateTime } from "@/lib/date-format";
import { resolveAppMessage } from "@/lib/i18n";
import { useAdminBreadcrumbTrail } from "@/features/admin/hooks/use-admin-breadcrumb-trail";

export default function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();

  const [modalMode, setModalMode] = useState<"suspend" | "restore" | null>(null);
  const [actionError, setActionError] = useState<MessageKey | null>(null);
  const attempts = useRef(new Map<string, string>());
  function requestKey(payload: unknown) {
    const fingerprint = JSON.stringify(payload);
    let key = attempts.current.get(fingerprint);
    if (!key) {
      key = crypto.randomUUID();
      attempts.current.set(fingerprint, key);
    }
    return key;
  }

  const { data: user, isLoading, error } = useAdminUserDetailQuery(id);
  // Why: /admin/users/:id is one level below the user list but the header only showed the list.
  // How: appends the account name (or email) as the current crumb once the account is loaded.
  useAdminBreadcrumbTrail(
    10,
    user ? [{ key: "user", label: user.fullName || user.email }] : null,
  );
  const suspendUserMutation = useAdminSuspendUserMutation(id);
  const restoreUserMutation = useAdminRestoreUserMutation(id);

  const defaultSuspendReason = resolveAppMessage(
    "pages.admin.suspendModal.defaultReason" as MessageKey,
  );

  const handleConfirmSuspend = async (reason?: string) => {
    setActionError(null);
    try {
      if (user?.version === undefined)
        throw new Error(ADMIN_ACCOUNT_ERRORS.staleVersion);
      const input = {
        reason: reason?.trim() || defaultSuspendReason,
        expectedVersion: user.version,
      };
      await suspendUserMutation.mutateAsync({
        ...input,
        idempotencyKey: requestKey({
          operation: ADMIN_ACCOUNT_OPERATIONS.suspend,
          ...input,
        }),
      });
      attempts.current.clear();
      setModalMode(null);
    } catch (error) {
      setActionError(accountMutationErrorKey(error));
    }
  };

  const handleConfirmRestore = async () => {
    setActionError(null);
    try {
      if (user?.version === undefined)
        throw new Error(ADMIN_ACCOUNT_ERRORS.staleVersion);
      const input = { expectedVersion: user.version };
      await restoreUserMutation.mutateAsync({
        ...input,
        idempotencyKey: requestKey({
          operation: ADMIN_ACCOUNT_OPERATIONS.restore,
          ...input,
        }),
      });
      attempts.current.clear();
      setModalMode(null);
    } catch (error) {
      setActionError(accountMutationErrorKey(error));
    }
  };

  if (isLoading) {
    return (
      <div className="flex flex-col space-y-6 pb-12">
        <Skeleton className="h-10 w-48 bg-muted" />
        <Skeleton className="h-6 w-96 bg-muted" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Skeleton className="h-63 w-full rounded-xl bg-muted" />
          <Skeleton className="h-63 w-full rounded-xl bg-muted" />
        </div>
      </div>
    );
  }

  if (error || !user) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <p className="text-base font-semibold text-foreground">
          {resolveAppMessage("pages.admin.usersList.errorTitle" as MessageKey)}
        </p>
        {/* Why: the "back to users" button duplicated the header breadcrumb, whose "Tài khoản người dùng" crumb already links to the list. */}
      </div>
    );
  }

  return (
    <div
      data-figma-node="1662:3090"
      data-figma-name="46 Admin · User account detail"
      className="flex flex-col space-y-6 pb-12"
    >
      {/* Page header. Why: the right-aligned "Back to users" button was removed because the shell
          breadcrumb (Tài khoản người dùng > account) already provides that navigation. */}
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-[30px] font-semibold text-foreground tracking-tight leading-tight">
            {resolveAppMessage("pages.admin.userDetail.title" as MessageKey)}
          </h1>
          <p className="text-[14px] text-muted-foreground mt-1">
            {resolveAppMessage(
              "pages.admin.userDetail.description" as MessageKey,
            )}
          </p>
        </div>
      </div>

      {/* User Identity Hero Banner */}
      <AdminUserIdentityHero
        fullName={user.fullName}
        email={user.email}
        role={user.role}
        status={user.status}
      />

      {actionError && (
        <p role="alert" className="text-destructive text-sm font-medium">
          {resolveAppMessage(actionError)}
        </p>
      )}

      {/* Two Details and Actions Cards */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <AdminAccountDetailsCard user={user} />
        <AdminAdministrativeActionsCard
          key={`${user.id}:${user.version}`}
          user={user}
          onRestore={async () => {
            setActionError(null);
            setModalMode("restore");
          }}
          isRestoring={restoreUserMutation.isPending}
          onOpenSuspendModal={() => {
            setActionError(null);
            setModalMode("suspend");
          }}
        />
      </div>

      {/* Usage Summary */}
      <AdminUsageSummary usageSummary={user.usageSummary} />

      {/* Recent Assessment Activity Card */}
      <AdminRecentAssessmentCard
        assessmentName={
          user.usageSummary?.lastAssessmentAt
            ? resolveAppMessage(
                "pages.admin.userDetail.usageSummary.metrics.lastAssessment" as MessageKey,
              )
            : resolveAppMessage(
                "pages.admin.userDetail.recentAssessment.noActivity" as MessageKey,
              )
        }
        timestamp={
          user.usageSummary?.lastAssessmentAt
            ? formatLocaleDateTime(user.usageSummary.lastAssessmentAt)
            : undefined
        }
        onViewAssessment={() => router.push("/admin/tracking")}
      />

      {/* Suspend / Restore Confirmation Modal */}
      <AdminSuspendModal
        isOpen={modalMode !== null}
        mode={modalMode ?? "suspend"}
        user={user}
        onClose={() => {
          setActionError(null);
          setModalMode(null);
        }}
        onConfirm={
          modalMode === "restore" ? handleConfirmRestore : handleConfirmSuspend
        }
        isPending={
          modalMode === "restore"
            ? restoreUserMutation.isPending
            : suspendUserMutation.isPending
        }
        errorMessage={actionError ? resolveAppMessage(actionError) : undefined}
      />
    </div>
  );
}
