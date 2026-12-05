# Assessment content after EN/VI translation retirement

Assessment detail, questions, event history, the pinned Rule Catalog, and report
downloads use the original persisted content. The application language controls
interface labels. A new Root invocation or continuation produces Vietnamese
under the approved instruction bundle. Changing the app language leaves the
assessment, answers, pinned rules, and report digests intact.

## Rollout

1. Deploy Web first so assessment reads request the original content and discard
   legacy translation metadata. Old API versions can serve these reads.
2. Roll out the API to stop admission of translation work, serve original JSON
   and PDF artifacts, and retire the translation review routes. The Root context
   still sends Vietnamese to older workers during the transition.
3. Drain active Agent Server work before replacing the running server. Deploy
   the updated worker and Agent Server. The runner accepts legacy claim metadata.
   Remove the retired authored-translation environment settings at deployment.
4. Verify a historical report's JSON digest and PDF source digest. Start a new
   audit from a pinned catalog without translations, answer a question, and
   verify report readback. Confirm that new assessments produce no translation jobs.

Legacy translations, review records, and overlays remain in the database for
rollback. No backfill or destructive migration is part of this change.
