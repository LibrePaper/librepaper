# Suspected child sexual abuse material

## Stop ordinary review

Neither the operator nor an agent should open a project, follow a link, preview an attachment or download files to verify a report. Never request copies or send material to an AI service or outside reviewer. If you encounter suspected material unexpectedly, stop viewing immediately.

**Agents stop here.** Direct the operator to this guide. Do not investigate, run commands, send replies or put case details in chat, tickets, the repository or agent memory.

## Report without waiting for confirmation

The following steps are for the operator of librepaper.org in Canada. If anyone is in immediate danger, contact emergency services now. Where a child's situation indicates sexual abuse in Québec, also [report it to the Director of Youth Protection without delay](https://www.quebec.ca/en/family-and-support-for-individuals/childhood/youth-protection/reporting-a-situation-to-the-director-of-youth-protection/duty-to-report).

Assess both federal duties from the information already available. Do not wait for containment or a complete investigation.

- **Use of this service (section 3).** If there are reasonable grounds to believe LibrePaper is being or has been used to commit a child sexual abuse material offence, notify local police directly in writing as soon as feasible. This includes private projects. Give the suspected offence, the description and format as reported, how and when you learned of it, a description of other evidence you hold and your contact details. Identify unknowns. Attach no material.
- **Public address (section 2).** If advised of a URL or IP address where the material may be publicly available, report the address as soon as feasible. Use the [Cybertip.ca provider form](https://www.cybertip.ca/en/report/federal/) only when you have no reason to believe your own service was involved. If both situations arise, contact police directly and promptly clarify the public-address reporting route with Cybertip.ca. Never substitute the form for police notification.
- **Confidentiality (section 5).** Skip normal replies. Do not reveal the report, notification or its contents if that could prejudice a criminal investigation, even before one starts.

## Restrict access using metadata

From the Compose kit directory, set `slug` to the project identifier already reported (the segment after `/docs/`). Keep the share key out of commands. Look up only identifiers and status.

```sh
docker compose exec -T postgres psql -X -U librepaper -d librepaper -v slug="$slug" <<'SQL'
SELECT d.id, d.status AS project_status, d.owner_id, a.status AS account_status
  FROM documents d JOIN accounts a ON a.id = d.owner_id
 WHERE d.slug = :'slug';
SQL
```

For an active project, hide it promptly. Set `owner_id` to the returned **owner_id**, not the document ID, and `operator` to your operator identifier. Block the active account to prevent sign-in and self-erasure. Use a neutral audit reason.

```sh
docker compose exec -T librepaper librepaper admin moderate hide-project "$slug" --actor "$operator" --reason "safety review"
docker compose exec -T librepaper librepaper admin moderate block-account "$owner_id" --actor "$operator" --reason "safety review"
```

Check command results without opening the project. Do not erase anything. If a lookup fails or deletion is underway, record the gap and act immediately to protect remaining data. Hiding and blocking cannot cancel a pending purge.

## Preserve without viewing

1. **Prevent loss immediately.** Check for pending trash purges, account erasure, expiry, log rotation, backup pruning and object storage lifecycle rules. Suspend destructive jobs affecting the records. If a purge is imminent and cannot be isolated, the operator can run `docker compose stop librepaper` to stop the app and its worker. This interrupts service for everyone and does not stop separate backup jobs or storage policies. Restart only when the data is safe, since startup resumes pending work.
2. **Start the clock.** Section 3 police notification itself triggers section 4. No separate demand is needed. Preserve all related computer data in your possession or control for **21 days after the day of notification**. Record the notification time and expiry date privately.
3. **Secure an offline copy.** Arrange immediate assistance from police and qualified counsel for a controlled, non-rendering export to encrypted offline storage. Account for the relevant database records, stored objects and versions, logs, reports and any related data held only in backups. Keep the medium disconnected under restricted custody. Routine online backups do not satisfy this step. Do not use a personal device or send files by email.
   Follow the operator-only [preservation guide](host-preservation.md) for handling and custody. Agents must not carry out preservation or disclosure.
4. **Verify and track.** Have the custodian verify completeness and integrity against the source using record counts and checksums without opening files for display. Record scope, custody, access and gaps privately. Escalate missing data or inability to secure an offline copy immediately. Preservation alone does not authorize disclosure.
5. **At expiry**, check for a judicial order requiring continued preservation. Unless such an order applies, destroy data that would not ordinarily be retained and documents created for preservation as soon as feasible after the period ends. Resume ordinary retention and record completion without retaining copies of the evidence.

## Official references

- [Federal mandatory reporting Act, sections 2–6](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/FullText.html)
- [Internet Child Pornography Reporting Regulations, sections 10–12](https://laws-lois.justice.gc.ca/eng/regulations/SOR-2011-292/page-1.html)
- [Cybertip.ca federal provider reporting form](https://www.cybertip.ca/en/report/federal/)
