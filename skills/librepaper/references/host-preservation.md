# Host preservation

**Operator only.** Agents may explain this guide. They must not handle case data, generate keys, run exports or contact anyone. Keep identifiers, private keys and custody records out of chat and the repository.

## Safety and authority

If suspected child sexual abuse material (CSAM) is involved, follow [host-child-safety.md](host-child-safety.md) first. Do not open, preview, copy, or otherwise view suspected material. Coordinate with police and counsel so any preservation is supervised and consistent with their instructions. Do not create a local copy or archive of suspected material as a precaution.

Record the legal basis, scope, start time, deadline and custodian privately. Use the applicable law, demand or order to determine the deadline. The child safety deadline does not apply to every request. Protect at-risk records immediately while clarifying uncertainties with counsel. Preservation alone does not authorize disclosure.

## Protect the live account and backups

- **Live account.** When appropriate, use the [moderation commands](host-moderation.md) to hide the project and block the owner. This restricts access but cannot cancel a purge. Check for pending account erasure, trash deletion, expiry, object lifecycle rules and log rotation. Prevent loss of required records before collection. LibrePaper has no built-in legal hold.
- **Routine backups.** The hourly backup still includes hidden projects and blocked accounts. An encrypted export changes neither the source nor any backup. Identify snapshots and replicas holding unique records before they expire. Protect those records without freezing or deleting the whole backup repository. For suspected illegal content, promptly ask police and counsel how to handle existing copies and ongoing backups.
- **Recovery.** Before a [restore or drill](host-backups.md), check whether the snapshot predates restrictions or deletions. Isolate any authorized restore from users and backup jobs. Reapply subsequent restrictions and authorized deletions before reconnecting, subject to preservation duties.

## Collect only the required data

There is no native targeted exporter for this workflow. Have the custodian identify and approve a consistent, bounded set of records and objects, relevant logs, and applicable backups. Document the selection method and time range so the set can be reproduced. Do not improvise a broad database or filesystem dump.

## Encrypt and verify

On a trusted offline machine, in a fresh private directory on secure key media, generate a dedicated age identity for the case.

```sh
umask 077
age-keygen -o identity.txt
age-keygen -y identity.txt > recipient.txt
```

Keep the private identity and any recovery copy offline, separate from the archive. Transfer only `recipient.txt` to the encryption host. Confirm its public key against the offline original. Test recovery with harmless data before relying on the key.

This Bash example uses synthetic input in a fresh private directory.

```bash
umask 077
set -euo pipefail
set -C
printf '%s\n' 'synthetic example only' | age -R recipient.txt > drill.age
sha256sum drill.age
```

For an authorized collection, have the custodian stream the approved source directly into age without plaintext staging or previews. Use a unique output name. If any stage fails, treat the archive as incomplete and escalate the gap. Reconcile source counts and checksums with the custodian's inventory. A matching archive hash alone cannot detect missing records.

Transfer the encrypted archive to dedicated media. Compare its SHA-256 digest on the destination with the recorded source digest, then disconnect and secure the medium. Log times, scope, verification, custody transfers, access and gaps privately.

## Close the case

- Check for continuing obligations before release. Dispose of preservation-only records and copies on the applicable schedule, including staging copies and dedicated keys and their backups. Destroying a key alone leaves the encrypted files in place.
- Decide separately whether the account stays blocked, access is restored or data must be erased. Never automatically unblock or erase an account when a preservation period ends.
- Resume ordinary retention where permitted. Track residual snapshots and replicas through expiry. Record completion without retaining evidence in the log.
