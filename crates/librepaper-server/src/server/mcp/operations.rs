//! Domain operations behind the five MCP tools. Transport ids never identify effects.
use super::*;
use librepaper_room::room::agent::{self, OperationKey};
use librepaper_room::room::source_change::{
    self, Origin, Patch, SourceChange, SourceFile, SourceTree,
};
use librepaper_room::room::withdraw;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct CandidateGrant {
    #[serde(default)]
    pub account_id: String,
    #[serde(default)]
    pub generation: String,
    #[serde(default)]
    pub link_hash: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Candidate {
    pub view_id: String,
    pub base_tree_digest: String,
    pub tree_digest: String,
    pub patches: Vec<Patch>,
    pub dependencies: Vec<source_change::Dependency>,
    pub operation: OperationKey,
    #[serde(default)]
    pub parent_request_id: String,
    pub digest: String,
    pub validation: String,
    /// The file a compile validation renders. Empty for a source-only
    /// candidate, which is never rendered.
    #[serde(default)]
    pub render_path: String,
    pub publish: String,
    pub expires_at: i64,
    #[serde(default)]
    pub grant: CandidateGrant,
}

#[derive(Serialize, Deserialize)]
struct Admission {
    digest: String,
    /// The command family is part of recovery identity. Old admissions have
    /// no family and deliberately remain unresolved.
    #[serde(default)]
    tool: String,
    /// Small server-selected recovery handles only; mutation arguments and
    /// document text are never retained in this transport record.
    #[serde(default)]
    context: Value,
}

/// What `mcp_record_definite_refusal` found for one failed effect.
enum RefusalRecord {
    /// No admission survives for this request, or it names a different
    /// request: there is nothing new to record.
    Unrecorded,
    /// The refused operation's durable effect is a private candidate, kept
    /// as is rather than overwritten with a refusal.
    PrivateCandidate(Admission),
    /// The refusal itself is now the retained outcome.
    Recorded,
}

/// An agent change's refusal as an MCP failure. The code and the commit
/// state come from the refusal. The wording is MCP's own: the error's
/// description, with the moved files named, which a plain HTTP caller does
/// not get.
pub(super) fn failure(error: source_change::AgentError) -> Failure {
    let message = match &error {
        source_change::AgentError::Changed(paths) => {
            format!(
                "these files changed: {}; read the document again",
                paths.join(", ")
            )
        }
        other => other.to_string(),
    };
    let mut failure = crate::server::refusal::mcp(&Refusal::from(&error));
    failure.message = message;
    failure
}

/// What identifies "this operation, sent again": the tool and its arguments,
/// with every object's keys sorted at every depth.
///
/// `serde_json` is built with `preserve_order` here -- an ACP dependency
/// turns the feature on for the whole graph -- so an argument object keeps
/// whatever order the client wrote it in. Hashing that order made two
/// spellings of one call two different operations, which is not what an
/// operation key means. Array order is part of the value and stays.
///
/// Deliberately not shared with `room::catalog`'s comment-version tokens or
/// the assistant's task fingerprints. Those hash bytes that clients hold and
/// that outlive a restart, so they are not free to be defined well; this one
/// is (REVIEW finding 12).
///
/// **Admissions across this change.** The digest is not an identity of its
/// own: `mcp_refuse_if_admitted` refuses every key that has already been
/// admitted, whatever digest it carries. An admission stored under the old
/// digest therefore still refuses a retry -- with `operation_key_reused`
/// rather than `outcome_unknown`, both refusals -- and no effect can run a
/// second time because of this. Admissions are stored against the operation
/// epoch and expire with it, so the mixed spelling does not outlive one
/// epoch's lifetime. Nothing is migrated.
pub(super) fn operation_digest(name: &str, args: &Value) -> String {
    librepaper_base::canonical_json::sha256_hex(&json!({"tool": name, "arguments": args}))
}

/// Only private staging splits an independent batch into one command per
/// patch. A published pass is one command that carries every patch, so all
/// of its edits are located against the same head and applied together.
fn splits_into_children(args: &Value) -> bool {
    args["batch"] == "independent" && args["publish"].as_str() == Some("private")
}

fn independent_child_digests(
    actor: &str,
    key: &OperationKey,
    args: &Value,
    tool: &str,
) -> Vec<String> {
    if tool != "document_propose" || !splits_into_children(args) {
        return Vec::new();
    }
    args["patches"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, patch)| {
            let mut child = args.clone();
            child["batch"] = json!("atomic");
            child["patches"] = json!([patch]);
            child["operation"] = json!(key.batch_child(actor, index));
            operation_digest(tool, &child)
        })
        .collect()
}

pub(super) fn tree_of_view(view: &View) -> Result<SourceTree<'_>, Failure> {
    // The capture holds the `Projection` the sequencer produced (§4.4). It
    // is used here only to look up each path's stable file id; there is no
    // separate canonical checkpoint to carry alongside it any more, so
    // `canonical` is left empty.
    let projection = view.snapshot.projection();
    let files = view
        .snapshot
        .texts()
        .iter()
        .map(|(path, text)| {
            (
                path.clone(),
                SourceFile {
                    file_id: projection
                        .files
                        .get(path)
                        .map(|entry| entry.id.as_str())
                        .unwrap_or_default(),
                    text: text.as_str(),
                },
            )
        })
        .collect();
    let assets = projection
        .files
        .iter()
        .filter(|(_, entry)| entry.kind == "asset")
        .map(|(path, entry)| (path.clone(), entry.digest.clone()))
        .collect();
    Ok(SourceTree {
        files,
        assets,
        revision: view.snapshot.tree_digest.clone(),
    })
}

fn apply_candidate_patches<'a>(
    texts: &mut std::collections::BTreeMap<String, String>,
    patches: impl Iterator<Item = &'a Patch>,
) -> Result<(), Failure> {
    let mut patches = patches.collect::<Vec<_>>();
    patches.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then(b.start.cmp(&a.start))
            .then(b.end.cmp(&a.end))
    });
    for patch in patches {
        let text = texts
            .get_mut(&patch.path)
            .ok_or_else(|| Failure::new("conflict", "candidate file missing"))?;
        if text.get(patch.start..patch.end) != Some(patch.exact.as_str()) {
            return Err(Failure::new("conflict", "candidate range changed"));
        }
        text.replace_range(patch.start..patch.end, &patch.replacement);
    }
    Ok(())
}

pub(super) fn candidate_texts(
    view: &View,
    candidate: &Candidate,
) -> Result<std::collections::BTreeMap<String, String>, Failure> {
    let mut texts = view.snapshot.texts().clone();
    apply_candidate_patches(&mut texts, candidate.patches.iter())?;
    Ok(texts)
}

pub(super) fn candidate_source(
    view: &View,
    candidate: &Candidate,
    path: &str,
) -> Result<String, Failure> {
    let text = view
        .snapshot
        .texts()
        .get(path)
        .cloned()
        .ok_or_else(|| Failure::new("not_found", "candidate file missing"))?;
    let mut texts = std::collections::BTreeMap::from([(path.to_string(), text)]);
    apply_candidate_patches(
        &mut texts,
        candidate.patches.iter().filter(|patch| patch.path == path),
    )?;
    texts
        .remove(path)
        .ok_or_else(|| Failure::new("not_found", "candidate file missing"))
}

impl Server {
    pub(super) fn mcp_operation_receipt(
        &self,
        actor: &str,
        key: &OperationKey,
        digest: &str,
        tool: &str,
        document_id: uuid::Uuid,
    ) -> Result<librepaper_engine::storage::postgres::OperationReceipt, Failure> {
        let expires_at = self.mcp_epoch(actor, key, true)?;
        Ok(librepaper_engine::storage::postgres::OperationReceipt {
            document_id,
            actor: actor.to_owned(),
            request_id: key.scoped_request_id(actor),
            digest: digest.to_owned(),
            tool: tool.to_owned(),
            retain_secs: (expires_at - now_unix()).max(0),
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn mcp_admit(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        tool: &str,
        args: &Value,
        digest: &str,
    ) -> Result<(), Failure> {
        let expiry = self.mcp_epoch(actor, key, false)?;
        let id = key.scoped_request_id(actor);
        let child_digests = independent_child_digests(actor, key, args, tool);
        if let Err(error) = self
            .mcp_store(
                slug,
                actor,
                who,
                &id,
                "admission",
                &Admission {
                    digest: digest.to_owned(),
                    tool: tool.to_owned(),
                    context: json!({
                        "candidate_id": args.get("candidate_id").cloned().unwrap_or_else(|| {
                            if tool == "document_propose" {
                                json!(format!("candidate_{}", librepaper_base::digest::Digest::of(format!("{actor}\0{}\0{digest}", key.scoped_request_id("")).as_bytes()).to_hex()))
                            } else { Value::Null }
                        }),
                        "action": args.get("action").cloned().unwrap_or(Value::Null),
                        "batch": args.get("batch").cloned().unwrap_or(Value::Null),
                        "batch_count": args.get("patches").and_then(Value::as_array).map_or(0, Vec::len),
                        "publish": args.get("publish").cloned().unwrap_or(Value::Null),
                        "validation": args.get("validation").cloned().unwrap_or(Value::Null),
                        "child_digests": child_digests,
                    }),
                },
                expiry,
                false,
            )
            .await
        {
            if self
                .mcp_load::<Admission>(slug, actor, who, &id, "admission")
                .await
                .is_ok_and(|old| old.digest != digest)
            {
                return Err(Failure::new(
                    "operation_key_reused",
                    "operation key already admitted different arguments",
                ));
            }
            return Err(error);
        }
        Ok(())
    }

    pub(super) fn mcp_epoch(
        &self,
        actor: &str,
        key: &OperationKey,
        allow_expired: bool,
    ) -> Result<i64, Failure> {
        key.validate().map_err(failure)?;
        let parts: Vec<_> = key.epoch.split('.').collect();
        if parts.len() != 3 || !verify(&self.key, actor, &parts[..2].join("."), parts[2]) {
            return Err(Failure::new(
                "expired_epoch",
                "capture a view to obtain an operation epoch",
            ));
        }
        let expiry = parts[0]
            .parse::<i64>()
            .map_err(|_| Failure::new("expired_epoch", "invalid epoch"))?;
        if !allow_expired && expiry <= now_unix() {
            return Err(Failure::new(
                "expired_epoch",
                "capture a fresh view; expired keys cannot admit new effects",
            ));
        }
        Ok(expiry)
    }

    /// The admission guard refuses to run an admitted key a second time.
    /// `document_result` separately reads a transaction-bound outcome when
    /// one exists. Passing `digest` also refuses reuse for changed arguments.
    pub(super) async fn mcp_refuse_if_admitted(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        digest: Option<&str>,
    ) -> Result<(), Failure> {
        self.mcp_epoch(actor, key, true)?;
        let id = key.scoped_request_id(actor);
        match self
            .mcp_load::<Admission>(slug, actor, who, &id, "admission")
            .await
        {
            Ok(admitted) if digest.is_some_and(|digest| digest != admitted.digest) => Err(
                Failure::new(
                    "operation_key_reused",
                    "operation key already admitted different arguments",
                ),
            ),
            Ok(_) => Err(Failure::new(
                "outcome_unknown",
                "this operation was admitted previously; query document_result with its original identity for retained outcome evidence, and do not reexecute an uncertain write",
            )),
            Err(error) if error.code == "view_expired" => Ok(()),
            Err(error) => Err(error),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn mcp_operation(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        who: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        name: &str,
        args: &Value,
    ) -> Result<Value, Failure> {
        let result = self
            .mcp_operation_inner(auth, slug, actor, who, headers, arrival, name, args, "")
            .await;
        if let Err(error) = &result {
            if name != "document_result" && error.committed == Committed::No {
                if let Ok(key) = serde_json::from_value::<OperationKey>(args["operation"].clone()) {
                    let digest = operation_digest(name, args);
                    self.mcp_record_definite_refusal(slug, actor, who, &key, name, &digest, error)
                        .await?;
                }
            }
        }
        result
    }

    /// The "record a definite refusal" logic shared by a single operation and
    /// each item of an independent batch: load the admission a failed effect
    /// still owns, and either recognize its durable effect is a private
    /// candidate (left for `document_result` to recover) or store the
    /// refusal itself as the retained outcome. Returns `Unrecorded` when the
    /// admission does not survive or names a different request, in which
    /// case the caller has nothing new to report either.
    #[allow(clippy::too_many_arguments)]
    async fn mcp_record_definite_refusal(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        name: &str,
        digest: &str,
        error: &Failure,
    ) -> Result<RefusalRecord, Failure> {
        let admission = self
            .mcp_load::<Admission>(slug, actor, who, &key.scoped_request_id(actor), "admission")
            .await;
        let Ok(admission) = admission else {
            return Ok(RefusalRecord::Unrecorded);
        };
        if admission.tool != name || admission.digest != digest {
            return Ok(RefusalRecord::Unrecorded);
        }
        let candidate_id = admission.context["candidate_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if name == "document_propose"
            && self
                .has_private_candidate(slug, actor, who, key, digest, &candidate_id)
                .await
        {
            // Candidate storage is itself this operation's durable effect.
            // Preserve it for document_result; compilation still requires
            // verified render evidence.
            return Ok(RefusalRecord::PrivateCandidate(admission));
        }
        let room = self
            .rooms
            .get(slug)
            .await
            .map_err(|failure| Failure::new("unavailable", failure.to_string()))?;
        let receipt = self.mcp_operation_receipt(actor, key, digest, name, room.document_id)?;
        room.catalog()
            .store_operation_refusal(&receipt, error.code, &error.message)
            .await
            .map_err(|failure| Failure::new("unavailable", failure.to_string()))?;
        Ok(RefusalRecord::Recorded)
    }

    #[allow(clippy::too_many_arguments)]
    async fn mcp_operation_inner(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        who: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        name: &str,
        args: &Value,
        parent_request_id: &str,
    ) -> Result<Value, Failure> {
        if name == "document_result" {
            return self
                .mcp_result(auth, slug, actor, headers, arrival, args)
                .await;
        }
        let key: OperationKey = serde_json::from_value(args["operation"].clone())
            .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
        key.validate().map_err(failure)?;
        let digest = operation_digest(name, args);
        let (current, _) = self
            .recheck(auth)
            .await
            .map_err(|refusal| access_failure(&refusal))?;
        if !current.at_least(Role::Commenter) {
            return Err(Failure::new(
                "permission_changed",
                "comment access is required",
            ));
        }
        self.mcp_refuse_if_admitted(slug, actor, who, &key, Some(&digest))
            .await?;
        self.mcp_admit(slug, actor, who, &key, name, args, &digest)
            .await?;
        match name {
            "document_propose" => {
                if splits_into_children(args) {
                    let mut items = Vec::new();
                    for (index, patch) in
                        args["patches"].as_array().into_iter().flatten().enumerate()
                    {
                        let child_operation = key.batch_child(actor, index);
                        let mut child = args.clone();
                        child["batch"] = json!("atomic");
                        child["patches"] = json!([patch]);
                        child["operation"] = json!(child_operation);
                        let outcome = Box::pin(self.mcp_operation_inner(
                            auth,
                            slug,
                            actor,
                            &current,
                            headers,
                            arrival,
                            name,
                            &child,
                            &key.scoped_request_id(actor),
                        ))
                        .await;
                        if let Err(error) = &outcome {
                            if error.committed == Committed::No {
                                let child_digest = operation_digest(name, &child);
                                match self
                                    .mcp_record_definite_refusal(
                                        slug,
                                        actor,
                                        who,
                                        &child_operation,
                                        name,
                                        &child_digest,
                                        error,
                                    )
                                    .await?
                                {
                                    RefusalRecord::Unrecorded => {
                                        items.push(json!({"index":index,"error":{"code":error.code,"message":error.message}}));
                                        continue;
                                    }
                                    RefusalRecord::PrivateCandidate(child_admission) => {
                                        match self
                                            .mcp_recover_private_candidate(
                                                slug,
                                                actor,
                                                who,
                                                &child_operation,
                                                &child_admission,
                                            )
                                            .await
                                        {
                                            Ok(outcome) => items.push(json!({"index":index,"status":"committed","candidate_id":outcome["candidate_id"],"effects":outcome["effects"],"replay":true})),
                                            Err(recovery) => items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":recovery.message}})),
                                        }
                                        continue;
                                    }
                                    RefusalRecord::Recorded => {}
                                }
                            }
                        }
                        items.push(match outcome {
                            Ok(result) => json!({"index":index,"status":result["status"],"candidate_id":result["candidate_id"],"effects":result["effects"],"replay":result["replay"]}),
                            Err(error) => json!({"index":index,"status":if error.committed == Committed::No {"refused"}else{"outcome_unknown"},"error":{"code":error.code,"message":error.message}}),
                        });
                    }
                    // `independent` means each patch is its own command with
                    // its own retry record, so "did this batch replay" has
                    // no single answer -- one item can be a fresh commit
                    // while another, retried separately, replays. `replay`
                    // is carried per item above (`null` where the item's own
                    // command has none to report, e.g. a private candidate);
                    // there is no batch-level key here.
                    let result = json!({"operation":key,"status":"committed","batch":"independent","items":items});
                    // Access was rechecked before each child effect above;
                    // the final recheck runs once more before the batch result
                    // is handed back.
                    return Ok(result);
                }
                self.mcp_propose(
                    auth,
                    slug,
                    actor,
                    &current,
                    headers,
                    arrival,
                    args,
                    key,
                    digest,
                    parent_request_id,
                )
                .await
            }
            "document_withdraw" => {
                self.mcp_withdraw(slug, actor, &current, headers, arrival, args, &key, &digest)
                    .await
            }
            "document_apply" => {
                if !current.at_least(Role::Editor) {
                    return Err(Failure::new(
                        "permission_changed",
                        "editor access is required to apply source",
                    ));
                }
                let candidate: Candidate = self
                    .mcp_load(
                        slug,
                        actor,
                        who,
                        args["candidate_id"].as_str().unwrap_or_default(),
                        "candidate",
                    )
                    .await?;
                let consistency = serde_json::from_value(
                    args.get("consistency")
                        .cloned()
                        .unwrap_or(json!("exact_tree")),
                )
                .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
                if candidate.validation == "compile"
                    && consistency != source_change::Consistency::ExactTree
                {
                    return Err(Failure::new(
                        "conflict",
                        "compiled candidates require exact_tree application",
                    ));
                }
                if candidate.validation == "compile" {
                    let receipt = self
                        .load_render_receipt(
                            slug,
                            actor,
                            who,
                            args["candidate_id"].as_str().unwrap_or_default(),
                        )
                        .await?;
                    if receipt.status != "verified" || receipt.tree_digest != candidate.tree_digest
                    {
                        return Err(Failure::new(
                            "validation_failed",
                            "candidate has no matching successful render receipt",
                        ));
                    }
                }
                let request = SourceChange {
                    operation: key,
                    base_tree: candidate.base_tree_digest,
                    consistency,
                    dependencies: candidate.dependencies,
                    patches: candidate.patches,
                    request_digest: digest,
                    ..Default::default()
                };
                self.mcp_commit_change(auth, slug, actor, &current, headers, name, request)
                    .await
            }
            "document_files" => {
                if !current.at_least(Role::Editor) {
                    return Err(Failure::new(
                        "permission_changed",
                        "editor access is required to create, rename or delete files",
                    ));
                }
                let consistency = serde_json::from_value(
                    args.get("consistency")
                        .cloned()
                        .unwrap_or(json!("exact_tree")),
                )
                .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
                let create: Vec<source_change::CreateFile> =
                    serde_json::from_value(args.get("create").cloned().unwrap_or(json!([])))
                        .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
                let delete: Vec<source_change::DeleteFile> =
                    serde_json::from_value(args.get("delete").cloned().unwrap_or(json!([])))
                        .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
                let rename: Vec<source_change::RenameFile> =
                    serde_json::from_value(args.get("rename").cloned().unwrap_or(json!([])))
                        .map_err(|e| Failure::new("invalid_params", e.to_string()))?;
                // Without a digest the change applies to the document as it
                // is now. Collisions and missing files are still refused.
                let base_tree = match args["base_tree"].as_str() {
                    Some(digest) => digest.to_string(),
                    None => {
                        self.rooms
                            .get(slug)
                            .await
                            .map_err(|e| Failure::new("unavailable", e.to_string()))?
                            .agent_query_snapshot()
                            .await
                            .map_err(failure)?
                            .tree_digest
                    }
                };
                let request = SourceChange {
                    operation: key,
                    base_tree,
                    consistency,
                    create,
                    delete,
                    rename,
                    request_digest: digest,
                    ..Default::default()
                };
                self.mcp_commit_change(auth, slug, actor, &current, headers, name, request)
                    .await
            }
            "document_comment" => {
                if args["action"] == "label" {
                    return self
                        .mcp_label(
                            slug,
                            actor,
                            &current,
                            headers,
                            arrival,
                            (args, &key, &digest),
                        )
                        .await;
                }
                self.mcp_comment(slug, actor, who, headers, arrival, args, &key, &digest)
                    .await
            }
            _ => Err(Failure::new("invalid_params", "unknown tool")),
        }
    }

    /// Runs a source change as the agent through the room's command path and
    /// returns its receipt. Replays by operation id answer with the first one.
    #[allow(clippy::too_many_arguments)]
    async fn mcp_commit_change(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        current: &Viewer,
        headers: &HeaderMap,
        name: &str,
        request: SourceChange,
    ) -> Result<Value, Failure> {
        let mut authority = current
            .agent_authority(self.ceiling_for(&current.id), actor.to_string())
            .map_err(|InvalidCredential| {
                failure(source_change::AgentError::Conflict(
                    "document access changed".into(),
                ))
            })?;
        authority.authority.agent_label = super::agent_label(headers).unwrap_or_default();
        let room = self
            .rooms
            .get(slug)
            .await
            .map_err(|e| Failure::new("unavailable", e.to_string()))?;
        let operation_receipt = self.mcp_operation_receipt(
            actor,
            &request.operation,
            &request.request_digest,
            name,
            room.document_id,
        )?;
        let receipt = room
            .apply_source_change(
                request,
                Origin::Agent,
                authority,
                Some(operation_receipt),
                || async {
                    self.recheck(auth)
                        .await
                        .map(|_| ())
                        .map_err(|refusal| source_change::AgentError::Conflict(refusal.message))
                },
            )
            .await
            .map_err(failure)?;
        Ok(json!(receipt))
    }

    async fn mcp_label(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        (args, key, digest): (&Value, &OperationKey, &str),
    ) -> Result<Value, Failure> {
        if !who.at_least(Role::Editor) {
            return Err(Failure::new(
                "permission_changed",
                "editor access is required to label",
            ));
        }
        let view: View = self
            .mcp_load(
                slug,
                actor,
                who,
                args["view_id"]
                    .as_str()
                    .ok_or_else(|| Failure::new("invalid_params", "label requires view_id"))?,
                "view",
            )
            .await?;
        let _ = view;
        let room = self
            .rooms
            .get(slug)
            .await
            .map_err(|e| Failure::new("unavailable", e.to_string()))?;
        if let Some(why) = room.unreadable().await {
            return Err(Failure::new("unavailable", why));
        }
        // §7.1 checks nothing for a label: it always names whatever head
        // `take_label` finds. There is no `checkpoint_id` any more (§8.2) --
        // a label is `source_sequence` plus the frontier at that row -- so
        // that is what the response carries in place of one.
        let authority = who
            .authority(self.ceiling_for(&who.id))
            .map_err(|InvalidCredential| {
                Failure::new("permission_changed", "your access changed")
            })?;
        let by = room
            .signed_by(
                &who.id.id,
                &pseudonym_for(&self.mcp_author(headers, arrival, who, actor), slug),
            )
            .await;
        let request_id = super::comments::parse_uuid(
            &super::comments::comment_uuid(&key.scoped_request_id(actor)),
            "operation id",
        )?;
        let operation_receipt =
            self.mcp_operation_receipt(actor, key, digest, "document_comment", room.document_id)?;
        let (recorded, replay) = room
            .take_label_reporting_receipt(
                "agent",
                None,
                by,
                &authority,
                Some(request_id),
                operation_receipt,
            )
            .await
            .map_err(|error| Failure::new("conflict", error.to_string()))?;
        Ok(json!({
            "operation": key,
            "status": "committed",
            "action": "label",
            "source_sequence": recorded.source_sequence,
            "replay": replay,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn mcp_propose(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        who: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        args: &Value,
        key: OperationKey,
        digest: String,
        parent_request_id: &str,
    ) -> Result<Value, Failure> {
        let publish = args["publish"].as_str().unwrap_or("suggestions");
        if publish == "suggestions" && !who.at_least(Role::Suggester) {
            return Err(Failure::new(
                "permission_changed",
                "suggester access is required to publish tracked changes",
            ));
        }
        let view_id = args["view_id"].as_str().unwrap_or_default();
        let view: View = self.mcp_load(slug, actor, who, view_id, "view").await?;
        let tree = tree_of_view(&view)?;
        let mut patches = Vec::new();
        let mut dependencies = Vec::new();
        let inputs = args["patches"]
            .as_array()
            .ok_or_else(|| Failure::new("invalid_params", "patches required"))?;
        for input in inputs {
            let (path, mut start, mut end) = resolve_range(
                &view,
                view_id,
                input["range_id"].as_str().unwrap_or_default(),
                &self.key,
            )?;
            dependencies.push(source_change::Dependency {
                path: path.to_string(),
                file_id: tree.files[path].file_id.to_string(),
                file_hash: librepaper_base::digest::Digest::of(
                    view.snapshot.texts()[path].as_bytes(),
                )
                .to_hex(),
                start,
                end,
                exact: view.snapshot.texts()[path][start..end].to_string(),
            });
            if let Some(find) = input["find"].as_str() {
                if find.is_empty() {
                    return Err(Failure::new(
                        "ambiguous_range",
                        "find must be nonempty; use an explicit insertion range",
                    ));
                }
                let source = &view.snapshot.texts()[path][start..end];
                let matches = source
                    .char_indices()
                    .filter(|(at, _)| source[*at..].starts_with(find))
                    .take(2)
                    .collect::<Vec<_>>();
                if matches.len() != 1 {
                    return Err(Failure::new(
                        "ambiguous_range",
                        "find must identify exactly one occurrence in the captured range",
                    ));
                }
                start += matches[0].0;
                end = start + find.len();
            }
            patches.push(Patch {
                path: path.to_string(),
                file_id: tree.files[path].file_id.to_string(),
                start,
                end,
                exact: view.snapshot.texts()[path][start..end].to_string(),
                // The replacement is normalised here so the candidate digest, the render and the applied text agree on line endings.
                replacement: librepaper_base::text::LineEnding::normalise(
                    input["replacement"].as_str().unwrap_or_default(),
                )
                .into_owned(),
            });
        }
        for handle in args["dependencies"].as_array().into_iter().flatten() {
            let (path, start, end) = resolve_range(
                &view,
                view_id,
                handle.as_str().unwrap_or_default(),
                &self.key,
            )?;
            dependencies.push(source_change::Dependency {
                path: path.to_string(),
                file_id: tree.files[path].file_id.to_string(),
                file_hash: librepaper_base::digest::Digest::of(
                    view.snapshot.texts()[path].as_bytes(),
                )
                .to_hex(),
                start,
                end,
                exact: view.snapshot.texts()[path][start..end].to_string(),
            });
        }
        let request = SourceChange {
            operation: key.clone(),
            base_tree: view.snapshot.tree_digest.clone(),
            consistency: source_change::Consistency::ExactTree,
            dependencies: Vec::new(),
            patches: patches.clone(),
            request_digest: digest.clone(),
            ..Default::default()
        };
        source_change::validate_source_change(
            &tree,
            &request,
            &Origin::Agent,
            &librepaper_document::document::paths::rules(&self.config),
            self.config.max_files,
        )
        .map_err(failure)?;
        // Candidate/base digests name the complete document projection,
        // which `document_apply` checks against the head. Update the
        // captured projection's changed text entries and use its canonical
        // digest so the later apply sees the same identity.
        let mut candidate_texts = view.snapshot.texts().clone();
        apply_candidate_patches(&mut candidate_texts, patches.iter())?;
        let mut candidate_projection = view.snapshot.projection().clone();
        for patch in &patches {
            let Some(entry) = candidate_projection.files.get_mut(&patch.path) else {
                return Err(Failure::new(
                    "conflict",
                    "candidate file missing from projection",
                ));
            };
            let Some(text) = candidate_texts.get(&patch.path) else {
                return Err(Failure::new(
                    "conflict",
                    "candidate text missing from projection",
                ));
            };
            entry.digest = librepaper_base::digest::Digest::of(text.as_bytes()).to_hex();
            entry.bytes = text.len() as u64;
        }
        let validation = args["validation"].as_str().unwrap_or("source");
        let render_path = args["path"].as_str().unwrap_or_default();
        if validation == "compile" {
            if render_path.is_empty() {
                return Err(Failure::new(
                    "invalid_params",
                    "the path argument is required to compile: name the file to render",
                ));
            }
            if !candidate_texts.contains_key(render_path) {
                return Err(Failure::new(
                    "invalid_params",
                    "path does not name a text file in the document",
                ));
            }
        }
        let base_tree_digest = view.snapshot.tree_digest.clone();
        let tree_digest = candidate_projection.digest().to_hex();
        let candidate = Candidate {
            view_id: view_id.to_string(),
            base_tree_digest,
            tree_digest,
            patches,
            dependencies,
            operation: key.clone(),
            parent_request_id: parent_request_id.to_owned(),
            digest: digest.clone(),
            validation: validation.to_string(),
            render_path: render_path.to_string(),
            expires_at: view.expires_at,
            publish: publish.to_string(),
            grant: CandidateGrant {
                account_id: who.id.id.clone(),
                generation: who.id.session_generation.clone(),
                link_hash: who.link.clone(),
            },
        };
        let candidate_id = format!(
            "candidate_{}",
            librepaper_base::digest::Digest::of(
                format!("{actor}\0{}\0{digest}", key.scoped_request_id("")).as_bytes()
            )
            .to_hex()
        );
        self.mcp_store(
            slug,
            actor,
            who,
            &candidate_id,
            "candidate",
            &candidate,
            candidate.expires_at,
            true,
        )
        .await?;
        self.mcp_finish_proposal(
            auth,
            slug,
            actor,
            who,
            headers,
            arrival,
            &candidate_id,
            &candidate,
            &view,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn mcp_finish_proposal(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        who: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        candidate_id: &str,
        candidate: &Candidate,
        view: &View,
    ) -> Result<Value, Failure> {
        let key = &candidate.operation;
        let render = if candidate.validation == "compile" {
            Some(match self.load_render_receipt(slug,actor,who,candidate_id).await {
                Ok(receipt)=>receipt,
                Err(error) if error.code=="view_expired"=>self.mcp_render(auth,slug,actor,who,headers,candidate_id,candidate,&key.id).await.map_err(|error|error.with_data(json!({"candidate_id":candidate_id,"operation":key,"retry_tool":"document_result","retry_arguments":{"kind":"render","id":candidate_id}})))?,
                Err(error)=>return Err(error),
            })
        } else {
            None
        };
        if let Some(render) = &render {
            if render.status != "verified" {
                return Err(
                    Failure::new("validation_failed", "candidate compilation failed")
                        .with_data(json!({"candidate_id":candidate_id,"render":render})),
                );
            }
        }
        // `status: committed` means the candidate was stored, not that anyone
        // can see it. This branch is `publish: "private"`, where nothing is
        // visible and nothing has changed; the default, `publish:
        // "suggestions"`, overwrites both fields below. Callers read
        // "committed" as "done" and report an edit that never happened, so
        // the result says outright what has not happened yet.
        //
        // No `replay` key here: storing a private candidate runs no §7.2
        // command at all (it is candidate-store idempotency, keyed by the
        // request digest, not a `document_labels` retry record), so there is
        // nothing honest to report until the `publish: "suggestions"` branch
        // below actually runs one.
        let mut result = json!({"operation":key,"status":"committed","candidate_id":candidate_id,"tree_digest":candidate.tree_digest,"base_tree_digest":candidate.base_tree_digest,"validation":{"source":"passed","compile":"not_requested"},"effects":[],
            "published":false,
            "next":"This candidate is private: nobody can see it and the document is unchanged. Propose again with publish: \"suggestions\" to apply it as tracked changes, or, only if the user authorized direct edits, apply it with document_apply quoting this candidate_id. Report neither until one of them returns."});
        if let Some(render) = render {
            result["validation"]["compile"] = json!("passed");
            result["render"] = json!(render);
        }
        if candidate.publish == "suggestions" {
            if !who.at_least(Role::Suggester) {
                return Err(Failure::new(
                    "permission_changed",
                    "suggester access is required to finish this proposal",
                ));
            }
            let creator = self.mcp_display_name(headers, arrival, who, actor, slug);
            let room = self
                .rooms
                .get(slug)
                .await
                .map_err(|e| Failure::new("unavailable", e.to_string()))?;
            if let Some(why) = room.unreadable().await {
                return Err(Failure::new("unavailable", why));
            }
            // The pass is anchored fresh against the one head
            // `AgentTrackedCommand::evaluate` locks (§7 step 2); this module
            // supplies only what the candidate actually asked for. Every
            // patch of the pass travels in this one command, so all of them
            // are located against the same head before any is applied, and
            // the pass lands whole or not at all. The
            // command's request id is derived from the pass's own request
            // id, so a retried pass lands on the same label (§7.2) rather
            // than applying its edits twice.
            let pass = key.scoped_request_id(actor);
            let edits: Vec<agent::TrackedEdit> = candidate
                .patches
                .iter()
                .map(|patch| {
                    let source = &view.snapshot.texts()[&patch.path];
                    let prefix = source[..patch.start]
                        .chars()
                        .rev()
                        .take(64)
                        .collect::<String>()
                        .chars()
                        .rev()
                        .collect::<String>();
                    let suffix = source[patch.end..].chars().take(64).collect::<String>();
                    agent::TrackedEdit {
                        file_id: patch.file_id.clone(),
                        prefix,
                        exact: patch.exact.clone(),
                        suffix,
                        replacement: patch.replacement.clone(),
                    }
                })
                .collect();
            let request_id = super::comments::parse_uuid(
                &super::comments::comment_uuid(&format!("tracked\0{pass}")),
                "tracked pass id",
            )?;
            let mut cmd = agent::AgentTrackedCommand::new(
                room.catalog().clone(),
                room.document_id,
                request_id,
                edits,
                who.principal_key(),
                pass,
                uuid::Uuid::parse_str(&who.id.id).ok(),
                creator,
            )
            .map_err(|error| Failure::new("invalid_params", error))?;
            let authority =
                who.authority(self.ceiling_for(&who.id))
                    .map_err(|InvalidCredential| {
                        Failure::new("permission_changed", "your access changed")
                    })?;
            let operation_receipt = self.mcp_operation_receipt(
                actor,
                key,
                &candidate.digest,
                "document_propose",
                room.document_id,
            )?;
            let operation = key.clone();
            let patch_count = candidate.patches.len();
            let retained_candidate_id = candidate_id.to_owned();
            let mut cmd = librepaper_engine::log::recorded::RecordedCommand::new(
                &mut cmd,
                operation_receipt,
                move |outcome: &agent::TrackedReceipt| {
                    let effects = outcome
                        .changes
                        .iter()
                        .map(|id| json!({"kind":"change","id":id}))
                        .collect::<Vec<_>>();
                    json!({"tool":"document_propose","operation":operation,"status":"committed","candidate_id":retained_candidate_id,"effects":effects,"items":(0..patch_count).map(|index| json!({"index":index,"status":"committed"})).collect::<Vec<_>>(),"published":true})
                },
            );
            let (outcome, replay) = room
                .command_reporting_replay(&authority, &mut cmd)
                .await
                .map_err(super::comments::command_failure)?;
            result["replay"] = json!(replay);
            // The edits reach open editors as ordinary document updates
            // through the sequencer, the same as any other edit.
            result["effects"] = json!(outcome
                .changes
                .iter()
                .map(|id| json!({"kind":"change","id":id}))
                .collect::<Vec<_>>());
            // These changes are in the document now, marked pending.
            result["published"] = json!(true);
            // A pass applies all of its patches or none, so each one committed.
            result["items"] = json!((0..patch_count)
                .map(|index| json!({"index":index,"status":"committed"}))
                .collect::<Vec<_>>());
            result["next"] = json!(
                "These tracked changes are in the document now, marked pending. An editor accepts or rejects each one; do not report the words as final."
            );
            return Ok(result);
        }
        // No receipt is retained for private staging; the candidate was
        // already stored under the recheck at the top of `mcp_operation_inner`,
        // and the final recheck runs once more before the result is returned.
        Ok(result)
    }

    /// Rejects the caller's own pending tracked changes. The command checks
    /// ownership against head, so a change by anyone else is refused there.
    #[allow(clippy::too_many_arguments)]
    async fn mcp_withdraw(
        &self,
        slug: &str,
        actor: &str,
        current: &Viewer,
        headers: &HeaderMap,
        arrival: &Arrival,
        args: &Value,
        key: &OperationKey,
        digest: &str,
    ) -> Result<Value, Failure> {
        if !current.at_least(Role::Suggester) {
            return Err(Failure::new(
                "permission_changed",
                "suggester access is required to withdraw tracked changes",
            ));
        }
        let change_ids: Vec<String> = args["change_ids"]
            .as_array()
            .ok_or_else(|| Failure::new("invalid_params", "change_ids must be an array"))?
            .iter()
            .map(|id| {
                id.as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| Failure::new("invalid_params", "change_ids must be strings"))
            })
            .collect::<Result<_, _>>()?;
        let creator = self.mcp_display_name(headers, arrival, current, actor, slug);
        let room = self
            .rooms
            .get(slug)
            .await
            .map_err(|e| Failure::new("unavailable", e.to_string()))?;
        if let Some(why) = room.unreadable().await {
            return Err(Failure::new("unavailable", why));
        }
        let request_id = super::comments::parse_uuid(
            &super::comments::comment_uuid(&format!("withdraw\0{}", key.scoped_request_id(actor))),
            "withdraw id",
        )?;
        let mut cmd = withdraw::AgentWithdrawCommand::new(
            room.catalog().clone(),
            room.document_id,
            request_id,
            change_ids,
            current.principal_key(),
            uuid::Uuid::parse_str(&current.id.id).ok(),
            creator,
        )
        .map_err(|error| Failure::new("invalid_params", error))?;
        let authority =
            current
                .authority(self.ceiling_for(&current.id))
                .map_err(|InvalidCredential| {
                    Failure::new("permission_changed", "your access changed")
                })?;
        let operation_receipt =
            self.mcp_operation_receipt(actor, key, digest, "document_withdraw", room.document_id)?;
        let operation = key.clone();
        let mut cmd = librepaper_engine::log::recorded::RecordedCommand::new(
            &mut cmd,
            operation_receipt,
            move |outcome: &withdraw::WithdrawReceipt| {
                let effects = outcome
                    .withdrawn
                    .iter()
                    .map(|id| json!({"kind":"withdrawn","id":id}))
                    .collect::<Vec<_>>();
                json!({"tool":"document_withdraw","operation":operation,"status":"committed","effects":effects})
            },
        );
        let (outcome, replay) = room
            .command_reporting_replay(&authority, &mut cmd)
            .await
            .map_err(super::comments::command_failure)?;
        let effects = outcome
            .withdrawn
            .iter()
            .map(|id| json!({"kind":"withdrawn","id":id}))
            .collect::<Vec<_>>();
        Ok(json!({
            "operation": key,
            "status": "committed",
            "effects": effects,
            "replay": replay,
            "next": "These tracked changes are gone from the document; the text they replaced is back."
        }))
    }

    async fn mcp_result(
        &self,
        auth: &access::Authorized<access::rung::Read>,
        slug: &str,
        actor: &str,
        headers: &HeaderMap,
        arrival: &Arrival,
        args: &Value,
    ) -> Result<Value, Failure> {
        let (who, _) = self
            .recheck(auth)
            .await
            .map_err(|refusal| access_failure(&refusal))?;
        match args["kind"].as_str().unwrap_or("operation") {
            "operation" => {
                let key: OperationKey = serde_json::from_value(
                    args.get("target_operation")
                        .or_else(|| args.get("operation"))
                        .cloned()
                        .unwrap_or(Value::Null),
                )
                .map_err(|_| Failure::new("invalid_params", "operation identity required"))?;
                self.mcp_epoch(actor, &key, true)?;
                let admission = self
                    .mcp_load::<Admission>(
                        slug,
                        actor,
                        &who,
                        &key.scoped_request_id(actor),
                        "admission",
                    )
                    .await;
                match admission {
                    Ok(admission) => {
                        let room = self
                            .rooms
                            .get(slug)
                            .await
                            .map_err(|error| Failure::new("unavailable", error.to_string()))?;
                        if admission.tool == "document_propose"
                            && admission.context["batch"] == "independent"
                            && admission.context["publish"] == "private"
                        {
                            // The parent has no atomic mutation of its own;
                            // child receipts are the only complete account of
                            // what happened, even if finalization was refused.
                            return self
                                .mcp_recover_independent_batch(slug, actor, &who, &key, &admission)
                                .await;
                        }
                        let request_id = key.scoped_request_id(actor);
                        match room.catalog().operation_outcome(room.document_id, actor, &request_id).await
                            .map_err(|error| Failure::new("unavailable", error.to_string()))? {
                            Some(receipt) if receipt.digest == admission.digest
                                && receipt.tool == admission.tool
                                && !receipt.tool.is_empty() => {
                                    let mut outcome = receipt.outcome;
                                    outcome["operation"] = json!(key);
                                    Ok(outcome)
                                }
                            Some(_) => Err(Failure::new("operation_key_reused", "operation receipt does not match the admitted request")),
                            None if admission.tool == "document_propose"
                                && admission.context["publish"] == "private" => {
                                self.mcp_recover_private_candidate(slug, actor, &who, &key, &admission).await
                            }
                            None => Err(Failure::new("outcome_unknown", "no authoritative transaction receipt is available; inspect the document and do not retry this operation")),
                        }
                    }
                    Err(error) if error.code == "view_expired" => Err(Failure::new(
                        "outcome_unknown",
                        "no retained operation record; absence does not prove nonexecution",
                    )),
                    Err(error) => Err(error),
                }
            }
            "candidate" | "render" => {
                let candidate: Candidate = self
                    .mcp_load(
                        slug,
                        actor,
                        &who,
                        args["id"].as_str().unwrap_or_default(),
                        "candidate",
                    )
                    .await?;
                if args["kind"] == "render" {
                    let view = self
                        .mcp_load::<View>(slug, actor, &who, &candidate.view_id, "view")
                        .await?;
                    return self
                        .mcp_finish_proposal(
                            auth,
                            slug,
                            actor,
                            &who,
                            headers,
                            arrival,
                            args["id"].as_str().unwrap_or_default(),
                            &candidate,
                            &view,
                        )
                        .await;
                }
                Ok(
                    json!({"candidate_id":args["id"],"tree_digest":candidate.tree_digest,"base_tree_digest":candidate.base_tree_digest,"validation":candidate.validation,"expires_at":candidate.expires_at,"status":if candidate.validation=="compile"{"awaiting_renderer"}else{"ready"}}),
                )
            }
            "compile" => self.mcp_compile_result(&who, slug, args).await,
            _ => Err(Failure::new("invalid_params", "unknown result kind")),
        }
    }

    async fn mcp_recover_private_candidate(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        admission: &Admission,
    ) -> Result<Value, Failure> {
        let candidate_id = admission.context["candidate_id"]
            .as_str()
            .unwrap_or_default();
        let candidate: Candidate = self
            .mcp_load(slug, actor, who, candidate_id, "candidate")
            .await?;
        if candidate.validation == "compile" {
            let render = self
                .load_render_receipt(slug, actor, who, candidate_id)
                .await?;
            if render.status != "verified" || render.tree_digest != candidate.tree_digest {
                return Err(Failure::new(
                    "outcome_unknown",
                    "candidate compilation has no successful retained receipt",
                ));
            }
            return Ok(
                json!({"tool":"document_propose","operation":key,"status":"committed","candidate_id":candidate_id,"tree_digest":candidate.tree_digest,"base_tree_digest":candidate.base_tree_digest,"validation":{"source":"passed","compile":"passed"},"effects":[],"published":false}),
            );
        }
        Ok(
            json!({"tool":"document_propose","operation":key,"status":"committed","candidate_id":candidate_id,"tree_digest":candidate.tree_digest,"base_tree_digest":candidate.base_tree_digest,"validation":{"source":"passed","compile":"not_requested"},"effects":[],"published":false}),
        )
    }

    async fn has_private_candidate(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        digest: &str,
        candidate_id: &str,
    ) -> bool {
        if candidate_id.is_empty() {
            return false;
        }
        self.mcp_load::<Candidate>(slug, actor, who, candidate_id, "candidate")
            .await
            .is_ok_and(|candidate| {
                &candidate.operation == key
                    && candidate.digest == digest
                    && candidate.publish == "private"
            })
    }

    async fn mcp_recover_independent_batch(
        &self,
        slug: &str,
        actor: &str,
        who: &Viewer,
        key: &OperationKey,
        admission: &Admission,
    ) -> Result<Value, Failure> {
        let count = admission.context["batch_count"]
            .as_u64()
            .unwrap_or_default() as usize;
        if count == 0 || count > 100 {
            return Err(Failure::new(
                "outcome_unknown",
                "batch child outcomes are not retained",
            ));
        }
        let room = self
            .rooms
            .get(slug)
            .await
            .map_err(|error| Failure::new("unavailable", error.to_string()))?;
        let mut items = Vec::with_capacity(count);
        let mut effects = Vec::new();
        let expected_child_digests = admission.context["child_digests"].as_array();
        if expected_child_digests.map_or(0, Vec::len) != count {
            return Err(Failure::new(
                "outcome_unknown",
                "the parent batch has no complete child request identities",
            ));
        }
        for index in 0..count {
            let child = key.batch_child(actor, index);
            let child_request = child.scoped_request_id(actor);
            let expected_digest = expected_child_digests
                .and_then(|digests| digests.get(index))
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    Failure::new(
                        "outcome_unknown",
                        "a batch child request identity is unavailable",
                    )
                })?;
            let child_admission: Admission = match self
                .mcp_load(slug, actor, who, &child_request, "admission")
                .await
            {
                Ok(admission) => admission,
                Err(error) => {
                    items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":error.message}}));
                    continue;
                }
            };
            if child_admission.digest != expected_digest
                || child_admission.tool != "document_propose"
            {
                items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":"a child operation key was already used for a different request; this parent batch cannot claim its outcome"}}));
                continue;
            }
            let stored = room
                .catalog()
                .operation_outcome(room.document_id, actor, &child_request)
                .await
                .map_err(|error| Failure::new("unavailable", error.to_string()))?;
            let Some(stored) = stored else {
                if child_admission.tool == "document_propose"
                    && child_admission.context["publish"] == "private"
                {
                    match self
                        .mcp_recover_private_candidate(slug, actor, who, &child, &child_admission)
                        .await
                    {
                        Ok(outcome) => {
                            effects.extend(
                                outcome["effects"].as_array().into_iter().flatten().cloned(),
                            );
                            items.push(json!({"index":index,"status":"committed","candidate_id":outcome["candidate_id"],"effects":outcome["effects"],"replay":true}));
                        }
                        Err(error) => {
                            items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":error.message}}));
                        }
                    }
                } else {
                    items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":"no retained outcome for this batch item"}}));
                }
                continue;
            };
            if child_admission.digest != expected_digest
                || stored.digest != expected_digest
                || stored.tool != "document_propose"
            {
                items.push(json!({"index":index,"status":"outcome_unknown","error":{"code":"outcome_unknown","message":"a child receipt does not match the request recorded by the parent batch"}}));
                continue;
            }
            if stored.outcome["status"] == "refused" {
                items.push(
                    json!({"index":index,"status":"refused","error":stored.outcome["error"]}),
                );
                continue;
            }
            for effect in stored.outcome["effects"].as_array().into_iter().flatten() {
                effects.push(effect.clone());
            }
            items.push(json!({"index":index,"status":"committed","candidate_id":stored.outcome["candidate_id"],"effects":stored.outcome["effects"],"replay":true}));
        }
        Ok(
            json!({"tool":"document_propose","operation":key,"status":"committed","batch":"independent","items":items,"effects":effects,"recovered":true}),
        )
    }
}

#[cfg(test)]
mod digest_tests {
    use super::*;

    /// An operation key names one operation. Two spellings of the same
    /// arguments are the same operation, however the client ordered the
    /// keys -- including inside a nested object.
    #[test]
    fn reordering_keys_does_not_change_the_operation() {
        let one = json!({
            "operation": {"id": "a", "epoch": "e"},
            "patches": [{"path": "main.md", "start": 0, "end": 3}],
        });
        let other = json!({
            "patches": [{"end": 3, "path": "main.md", "start": 0}],
            "operation": {"epoch": "e", "id": "a"},
        });
        assert_eq!(
            operation_digest("document_propose", &one),
            operation_digest("document_propose", &other),
        );
    }

    /// Everything that is actually a difference stays one: a changed value,
    /// a reordered array, a different tool.
    #[test]
    fn a_real_difference_is_still_a_different_operation() {
        let base = json!({"patches": [{"path": "a.md"}, {"path": "b.md"}], "batch": "atomic"});
        let changed_value =
            json!({"patches": [{"path": "a.md"}, {"path": "b.md"}], "batch": "independent"});
        let reordered_array =
            json!({"patches": [{"path": "b.md"}, {"path": "a.md"}], "batch": "atomic"});
        let digest = operation_digest("document_propose", &base);
        assert_ne!(digest, operation_digest("document_propose", &changed_value));
        assert_ne!(
            digest,
            operation_digest("document_propose", &reordered_array),
            "an array's order is part of its value",
        );
        assert_ne!(digest, operation_digest("document_apply", &base));
    }

    #[test]
    fn independent_batch_child_identity_binds_the_original_patch() {
        let key = OperationKey {
            epoch: "epoch".into(),
            id: "batch".into(),
        };
        let first = json!({
            "operation": key.clone(),
            "batch": "independent",
            "publish": "private",
            "patches": [{"range_id":"r1","replacement":"first"}, {"range_id":"r2","replacement":"second"}],
        });
        let mut changed = first.clone();
        changed["patches"][1]["replacement"] = json!("different");
        let original_digests = independent_child_digests("actor", &key, &first, "document_propose");
        let changed_digests =
            independent_child_digests("actor", &key, &changed, "document_propose");
        assert_eq!(original_digests.len(), 2);
        let mut published = first.clone();
        published["publish"] = json!("suggestions");
        assert!(
            independent_child_digests("actor", &key, &published, "document_propose").is_empty(),
            "a published pass is one command, not children"
        );
        assert_eq!(original_digests[0], changed_digests[0]);
        assert_ne!(original_digests[1], changed_digests[1]);
    }
}
