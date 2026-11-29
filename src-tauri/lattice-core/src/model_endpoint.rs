//! Settings › Agent › Model endpoint: OpenAI-, Anthropic- or Gemini-compatible
//! APIs driven by Synara's Pi provider. Each endpoint has its own Pi agent
//! directory and Keychain item; Lattice mirrors them into Synara provider
//! instances before the sidecar starts.

mod keychain;
mod probe;
pub use probe::ProbeReport;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

const REGISTRY_FILE: &str = "model-endpoints.json";
const SETTINGS_FILE: &str = "userdata/settings.json";
const LEGACY_AGENT_DIR: &str = "pi-agent";
const MODELS_FILE: &str = "models.json";
const ENDPOINTS_DIR: &str = "pi-agent/endpoints";
const PROVIDER: &str = "lattice";
const INSTANCE_PREFIX: &str = "lattice_";
const KEY_HELPER: &str = "agent-endpoint-key";
pub(crate) const KEY_VARIABLE: &str = "LATTICE_MODEL_ENDPOINT_KEY";
const KEY_VARIABLE_PREFIX: &str = "LATTICE_MODEL_ENDPOINT_KEY_";
const NO_KEY: &str = "no-key";
const MAX_MODELS: usize = 16;
const MAX_MODEL_ID: usize = 200;
const MAX_ENDPOINTS: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Protocol {
    #[serde(rename = "openai-completions")]
    OpenAiCompletions,
    #[serde(rename = "anthropic-messages")]
    AnthropicMessages,
    #[serde(rename = "openai-responses")]
    OpenAiResponses,
    #[serde(rename = "google-generative-ai")]
    Google,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointModel {
    id: String,
    context_window: u32,
    max_tokens: u32,
    images: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
    protocol: Protocol,
    base_url: String,
    models: Vec<EndpointModel>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndpointRecord {
    id: String,
    name: String,
    endpoint: Endpoint,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registry {
    #[serde(default = "registry_version")]
    version: u32,
    #[serde(default)]
    endpoints: Vec<EndpointRecord>,
}

fn registry_version() -> u32 {
    1
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedEndpoint {
    pub id: String,
    pub name: String,
    pub endpoint: Endpoint,
    pub key_saved: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointStatus {
    pub endpoints: Vec<SavedEndpoint>,
    /// The selected endpoint, for settings panes that edit more than one.
    pub selected_id: Option<String>,
    /// The first endpoint, or the one just saved, for the GPUI single-endpoint pane.
    pub endpoint: Option<Endpoint>,
    pub key_saved: bool,
}

#[derive(Deserialize)]
#[serde(tag = "action", content = "value", rename_all = "lowercase")]
pub enum KeyUpdate {
    Keep,
    Replace(String),
    Remove,
}

impl Endpoint {
    fn normalized(mut self) -> Result<Self, String> {
        self.base_url = normalized_base_url(self.protocol, &self.base_url)?;
        if self.models.is_empty() || self.models.len() > MAX_MODELS {
            return Err(format!("Give between 1 and {MAX_MODELS} models."));
        }
        let mut seen = Vec::new();
        for model in &mut self.models {
            model.id = model.id.trim().to_string();
            if model.id.is_empty()
                || model.id.len() > MAX_MODEL_ID
                || model.id.chars().any(|c| c.is_control() || c.is_whitespace())
            {
                return Err("A model name is empty or has spaces in it.".into());
            }
            if seen.contains(&model.id) {
                return Err(format!("The model {} is listed twice.", model.id));
            }
            if !(1_024..=100_000_000).contains(&model.context_window)
                || !(1..=model.context_window).contains(&model.max_tokens)
            {
                return Err(format!("The token limits of {} are out of range.", model.id));
            }
            seen.push(model.id.clone());
        }
        Ok(self)
    }
}

fn normalized_base_url(protocol: Protocol, input: &str) -> Result<String, String> {
    let invalid = || "Enter the endpoint’s address, starting with https:// or http://.".to_string();
    let url = reqwest::Url::parse(input.trim()).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none_or(str::is_empty)
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    let mut base = url.as_str().trim_end_matches('/').to_string();
    let suffixes: &[&str] = match protocol {
        Protocol::OpenAiCompletions => &["/chat/completions"],
        Protocol::OpenAiResponses => &["/responses"],
        Protocol::AnthropicMessages => &["/v1/messages", "/messages", "/v1"],
        Protocol::Google => &["/models"],
    };
    if protocol == Protocol::Google {
        if let Some(index) = base.find("/models/") {
            base.truncate(index);
        }
    }
    for suffix in suffixes {
        if let Some(stripped) = base.strip_suffix(suffix) {
            base = stripped.to_string();
            break;
        }
    }
    Ok(base)
}

/// The command Pi runs for the key: this executable, quoted for the shell Pi
/// uses. On Windows that is Git Bash when installed, else `cmd.exe`, which
/// reads only double quotes, so the path takes them with forward slashes.
fn key_command(executable: &Path, id: &str) -> String {
    key_command_for(executable, cfg!(windows), id)
}

fn key_command_for(executable: &Path, windows: bool, id: &str) -> String {
    let path = executable.to_string_lossy();
    if windows {
        return format!("!\"{}\" {KEY_HELPER} {id}", path.replace('\\', "/"));
    }
    format!("!'{}' {KEY_HELPER} {id}", path.replace('\'', r"'\''"))
}

fn key_variable(id: &str) -> String {
    let mut suffix = String::with_capacity(id.len() * 2);
    for ch in id.chars() {
        match ch {
            '-' => suffix.push_str("_H"),
            '_' => suffix.push_str("_U"),
            ch => suffix.push(ch),
        }
    }
    format!("{KEY_VARIABLE_PREFIX}{suffix}")
}

fn registry_path(home_dir: &Path) -> PathBuf {
    home_dir.join(REGISTRY_FILE)
}

fn endpoint_dir(home_dir: &Path, id: &str) -> PathBuf {
    home_dir.join(ENDPOINTS_DIR).join(id)
}

fn read_json(path: &Path) -> Result<Option<Value>, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| format!("Could not read {}: invalid JSON.", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

fn write_json(home_dir: &Path, relative: &str, document: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(document).map_err(|error| error.to_string())?;
    crate::project_fs::ProjectDir::open(home_dir)?.atomic_write(relative, &bytes)
}

fn normalized_id(input: &str) -> Result<String, String> {
    let id = input.trim();
    let valid = id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && id.bytes().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-'));
    if valid {
        Ok(id.to_string())
    } else {
        Err("That endpoint ID is not valid.".into())
    }
}

fn normalized_name(input: &str) -> Result<String, String> {
    let name = input.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("Give the endpoint a name of at most 80 characters.".into());
    }
    Ok(name.to_string())
}

fn identity_for_url(base_url: &str) -> (&'static str, &'static str) {
    let host =
        reqwest::Url::parse(base_url).ok().and_then(|url| url.host_str().map(str::to_string));
    let is = |domain: &str| {
        host.as_deref().is_some_and(|host| host == domain || host.ends_with(&format!(".{domain}")))
    };
    match () {
        _ if is("deepseek.com") => ("deepseek", "DeepSeek"),
        _ if is("moonshot.cn") => ("kimi", "Kimi"),
        _ if is("aliyuncs.com") => ("qwen", "Qwen"),
        _ if is("bigmodel.cn") => ("zhipu", "智谱 GLM"),
        _ => ("default", "Model endpoint"),
    }
}

fn provider_kind(id: &str, base_url: &str) -> &'static str {
    let (kind, _) = identity_for_url(base_url);
    if matches!(kind, "deepseek" | "kimi" | "qwen" | "zhipu") && kind == id {
        kind
    } else {
        "custom"
    }
}

fn endpoint_from_entry(entry: &Map<String, Value>) -> Option<Endpoint> {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::to_string);
    let number = |key: &str, default: u32| {
        entry
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or(default)
    };
    let protocol = entry.get("api").cloned().and_then(|api| serde_json::from_value(api).ok());
    let models = entry.get("models").and_then(Value::as_array).map(|models| {
        models
            .iter()
            .filter_map(|model| {
                Some(EndpointModel {
                    id: model.get("id")?.as_str()?.to_string(),
                    context_window: number("contextWindow", 128_000),
                    max_tokens: number("maxTokens", 16_384),
                    images: model
                        .get("input")
                        .and_then(Value::as_array)
                        .is_some_and(|input| input.iter().any(|kind| kind == "image")),
                })
            })
            .collect::<Vec<_>>()
    });
    match (protocol, text("baseUrl"), models) {
        (Some(protocol), Some(base_url), Some(models)) => {
            Some(Endpoint { protocol, base_url, models })
        }
        _ => None,
    }
}

fn legacy_record(home_dir: &Path) -> Result<Option<EndpointRecord>, String> {
    let Some(document) = read_json(&home_dir.join(LEGACY_AGENT_DIR).join(MODELS_FILE))? else {
        return Ok(None);
    };
    let Some(entry) = document
        .get("providers")
        .and_then(|providers| providers.get(PROVIDER))
        .and_then(Value::as_object)
    else {
        return Ok(None);
    };
    let Some(endpoint) = endpoint_from_entry(entry) else { return Ok(None) };
    let (id, name) = identity_for_url(&endpoint.base_url);
    Ok(Some(EndpointRecord { id: id.into(), name: name.into(), endpoint }))
}

fn load_registry(home_dir: &Path) -> Result<Registry, String> {
    if let Some(document) = read_json(&registry_path(home_dir))? {
        return serde_json::from_value(document)
            .map_err(|_| "The endpoint settings file is not valid.".to_string());
    }
    let Some(record) = legacy_record(home_dir)? else {
        return Ok(Registry::default());
    };
    let legacy_key = keychain::read_legacy()?;
    if let Some(key) = legacy_key {
        if keychain::read(&record.id)?.is_none() {
            keychain::save(&record.id, &key)?;
        }
    }
    let registry = Registry { version: 1, endpoints: vec![record] };
    write_json(
        home_dir,
        REGISTRY_FILE,
        &serde_json::to_value(&registry).map_err(|e| e.to_string())?,
    )?;
    Ok(registry)
}

fn write_registry(home_dir: &Path, registry: &Registry) -> Result<(), String> {
    write_json(home_dir, REGISTRY_FILE, &serde_json::to_value(registry).map_err(|e| e.to_string())?)
}

fn key_saved(id: &str) -> bool {
    keychain::read(id).is_ok_and(|key| key.is_some())
}

fn status_of(registry: &Registry, selected: Option<&str>) -> EndpointStatus {
    let endpoints = registry
        .endpoints
        .iter()
        .map(|record| SavedEndpoint {
            id: record.id.clone(),
            name: record.name.clone(),
            endpoint: record.endpoint.clone(),
            key_saved: key_saved(&record.id),
        })
        .collect::<Vec<_>>();
    let selected = endpoints
        .iter()
        .find(|record| Some(record.id.as_str()) == selected)
        .or_else(|| endpoints.first());
    let selected_id = selected.map(|record| record.id.clone());
    let endpoint = selected.map(|record| record.endpoint.clone());
    let key_saved = selected.is_some_and(|record| record.key_saved);
    EndpointStatus { endpoints, selected_id, endpoint, key_saved }
}

fn with_endpoint(document: Option<Value>, record: &EndpointRecord, api_key: &str) -> Value {
    let mut document = document.filter(Value::is_object).unwrap_or_else(|| json!({}));
    let root = document.as_object_mut().expect("an object");
    if !root.get("providers").is_some_and(Value::is_object) {
        root.insert("providers".into(), json!({}));
    }
    let providers = root.get_mut("providers").and_then(Value::as_object_mut).expect("an object");
    let provider_id = format!("{INSTANCE_PREFIX}{}", record.id);
    let mut entry =
        providers.remove(&provider_id).filter(Value::is_object).unwrap_or_else(|| json!({}));
    let previous_models =
        entry.get("models").and_then(Value::as_array).cloned().unwrap_or_default();
    let models = record
        .endpoint
        .models
        .iter()
        .map(|model| {
            let mut value = previous_models
                .iter()
                .find(|previous| previous.get("id").and_then(Value::as_str) == Some(&model.id))
                .filter(|previous| previous.is_object())
                .cloned()
                .unwrap_or_else(|| json!({}));
            let fields = value.as_object_mut().expect("an object");
            fields.insert("id".into(), json!(model.id));
            fields.insert("contextWindow".into(), json!(model.context_window));
            fields.insert("maxTokens".into(), json!(model.max_tokens));
            let input = if model.images { json!(["text", "image"]) } else { json!(["text"]) };
            fields.insert("input".into(), input);
            value
        })
        .collect::<Vec<_>>();
    let fields = entry.as_object_mut().expect("an object");
    fields.insert("name".into(), json!(record.name));
    fields.insert("baseUrl".into(), json!(record.endpoint.base_url));
    fields.insert("api".into(), json!(record.endpoint.protocol));
    fields.insert("apiKey".into(), json!(api_key));
    fields.insert("models".into(), Value::Array(models));
    providers.insert(provider_id, entry);
    document
}

fn sync_pi_configs(home_dir: &Path, executable: &Path, registry: &Registry) -> Result<(), String> {
    let legacy_path = home_dir.join(LEGACY_AGENT_DIR).join(MODELS_FILE);
    if let Some(mut document) = read_json(&legacy_path)? {
        if let Some(providers) = document.get_mut("providers").and_then(Value::as_object_mut) {
            if providers.remove(PROVIDER).is_some() {
                let bytes =
                    serde_json::to_vec_pretty(&document).map_err(|error| error.to_string())?;
                crate::project_fs::ProjectDir::open(home_dir)?
                    .atomic_write(&format!("{LEGACY_AGENT_DIR}/{MODELS_FILE}"), &bytes)?;
            }
        }
    }
    for record in &registry.endpoints {
        let dir = endpoint_dir(home_dir, &record.id);
        std::fs::create_dir_all(&dir)
            .map_err(|error| format!("Could not create the endpoint settings folder: {error}"))?;
        let path = dir.join(MODELS_FILE);
        let document = read_json(&path)?;
        let api_key = if key_saved(&record.id) {
            key_command(executable, &record.id)
        } else {
            NO_KEY.to_string()
        };
        let document = with_endpoint(document, record, &api_key);
        let bytes = serde_json::to_vec_pretty(&document).map_err(|error| error.to_string())?;
        crate::project_fs::ProjectDir::open(&dir)?.atomic_write(MODELS_FILE, &bytes)?;
    }
    Ok(())
}

fn reconcile_provider_instances(home_dir: &Path, registry: &Registry) -> Result<(), String> {
    let mut document = read_json(&home_dir.join(SETTINGS_FILE))?.unwrap_or_else(|| json!({}));
    if !document.is_object() {
        return Err("The agent settings must be a JSON object.".into());
    }
    let settings = if document.get("settings").is_some() {
        document.get_mut("settings").expect("settings field exists")
    } else {
        &mut document
    };
    let settings = settings.as_object_mut().ok_or("The agent settings must be a JSON object.")?;
    if !settings.get("providerInstances").is_some_and(Value::is_object) {
        settings.insert("providerInstances".into(), json!({}));
    }
    let selected = settings
        .get("defaultProviderInstanceId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let provider = settings.get("defaultProvider").and_then(Value::as_str).map(str::to_string);
    let instances =
        settings.get_mut("providerInstances").and_then(Value::as_object_mut).expect("an object");
    instances.retain(|id, _| !id.starts_with(INSTANCE_PREFIX));
    for record in &registry.endpoints {
        let instance_id = format!("{INSTANCE_PREFIX}{}", record.id);
        instances.insert(
            instance_id,
            json!({
                "driver": "pi",
                "displayName": record.name,
                "enabled": true,
                "config": {
                    "agentDir": endpoint_dir(home_dir, &record.id).to_string_lossy(),
                    "latticeEndpointId": record.id,
                    "latticeProvider": provider_kind(&record.id, &record.endpoint.base_url),
                },
            }),
        );
    }
    if selected.starts_with(INSTANCE_PREFIX)
        && !instances.contains_key(&selected)
        && provider.as_deref() == Some("pi")
    {
        let fallback = registry
            .endpoints
            .first()
            .map(|record| format!("{INSTANCE_PREFIX}{}", record.id))
            .unwrap_or_default();
        settings.insert("defaultProviderInstanceId".into(), json!(fallback));
    }
    write_json(home_dir, SETTINGS_FILE, &document)
}

pub(crate) fn configure_sidecar(command: &mut Command, home_dir: &Path, executable: &Path) {
    command.env_remove("PI_CODING_AGENT_DIR");
    command.env_remove(KEY_VARIABLE);
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with(KEY_VARIABLE_PREFIX) {
            command.env_remove(name);
        }
    }
    let registry = match load_registry(home_dir) {
        Ok(registry) => registry,
        Err(error) => {
            log::warn!(target: "lattice::model_endpoint", "could not read endpoints: {error}");
            return;
        }
    };
    if let Err(error) = sync_pi_configs(home_dir, executable, &registry)
        .and_then(|()| reconcile_provider_instances(home_dir, &registry))
    {
        log::warn!(target: "lattice::model_endpoint", "could not configure endpoints: {error}");
    }
    #[cfg(target_os = "linux")]
    for record in &registry.endpoints {
        if let Ok(Some(key)) = keychain::read(&record.id) {
            command.env(key_variable(&record.id), key);
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(record) = registry.endpoints.first() {
        if let Ok(Some(key)) = keychain::read(&record.id) {
            command.env(KEY_VARIABLE, key);
        }
    }
}

#[cfg(any(test, target_os = "linux"))]
pub(crate) fn helper_key(passed: Option<std::ffi::OsString>) -> Result<Option<String>, String> {
    helper_key_for("default", passed)
}

fn helper_key_for(id: &str, passed: Option<std::ffi::OsString>) -> Result<Option<String>, String> {
    if cfg!(target_os = "linux") {
        if let Some(key) = passed.and_then(|key| key.into_string().ok()) {
            return Ok(keychain::normalized(&key));
        }
    }
    #[cfg(target_os = "macos")]
    if !cfg!(test) {
        return keychain::read_for_helper(id);
    }
    match keychain::read(id)? {
        Some(key) => Ok(Some(key)),
        None => Ok(None),
    }
}

fn save_profile(
    home_dir: &Path, executable: &Path, id: Option<String>, name: Option<String>,
    endpoint: Endpoint, key: KeyUpdate,
) -> Result<EndpointStatus, String> {
    let endpoint = endpoint.normalized()?;
    let mut registry = load_registry(home_dir)?;
    let existing =
        registry.endpoints.iter().find(|record| Some(record.id.as_str()) == id.as_deref()).cloned();
    let id = match id {
        Some(id) => normalized_id(&id)?,
        None => format!("endpoint-{}", uuid::Uuid::new_v4().simple()),
    };
    let name = match name.or_else(|| existing.as_ref().map(|record| record.name.clone())) {
        Some(name) => normalized_name(&name)?,
        None => identity_for_url(&endpoint.base_url).1.to_string(),
    };
    if !registry.endpoints.iter().any(|record| record.id == id)
        && registry.endpoints.len() >= MAX_ENDPOINTS
    {
        return Err(format!("Keep at most {MAX_ENDPOINTS} endpoints."));
    }
    match key {
        KeyUpdate::Keep => {}
        KeyUpdate::Replace(key) => {
            let key = keychain::normalized(&key).ok_or("That API key is not valid.")?;
            keychain::save(&id, &key)?;
        }
        KeyUpdate::Remove => {
            keychain::remove(&id)?;
        }
    }
    let record = EndpointRecord { id: id.clone(), name, endpoint };
    if let Some(index) = registry.endpoints.iter().position(|existing| existing.id == id) {
        registry.endpoints[index] = record;
    } else {
        registry.endpoints.push(record);
    }
    write_registry(home_dir, &registry)?;
    sync_pi_configs(home_dir, executable, &registry)?;
    Ok(status_of(&registry, Some(&id)))
}

fn remove_profile(home_dir: &Path, id: &str) -> Result<EndpointStatus, String> {
    let id = normalized_id(id)?;
    let mut registry = load_registry(home_dir)?;
    registry.endpoints.retain(|record| record.id != id);
    keychain::remove(&id)?;
    write_registry(home_dir, &registry)?;
    let dir = endpoint_dir(home_dir, &id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir)
            .map_err(|error| format!("Could not remove the endpoint settings: {error}"))?;
    }
    Ok(status_of(&registry, None))
}

async fn off_thread<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    crate::runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The endpoint settings worker stopped.".to_string())?
}

pub async fn get_model_endpoint(home_dir: PathBuf) -> Result<EndpointStatus, String> {
    off_thread(move || {
        let registry = load_registry(&home_dir)?;
        Ok(status_of(&registry, None))
    })
    .await
}

pub async fn save_model_endpoint(
    home_dir: PathBuf, endpoint: Endpoint, key: KeyUpdate,
) -> Result<EndpointStatus, String> {
    off_thread(move || {
        let executable = std::env::current_exe()
            .map_err(|error| format!("Could not locate the app executable: {error}"))?;
        let registry = load_registry(&home_dir)?;
        let id = registry
            .endpoints
            .first()
            .map(|record| record.id.clone())
            .unwrap_or_else(|| "default".into());
        save_profile(&home_dir, &executable, Some(id), None, endpoint, key)
    })
    .await
}

pub async fn save_model_endpoint_profile(
    home_dir: PathBuf, id: Option<String>, name: Option<String>, endpoint: Endpoint, key: KeyUpdate,
) -> Result<EndpointStatus, String> {
    off_thread(move || {
        let executable = std::env::current_exe()
            .map_err(|error| format!("Could not locate the app executable: {error}"))?;
        save_profile(&home_dir, &executable, id, name, endpoint, key)
    })
    .await
}

pub async fn remove_model_endpoint(home_dir: PathBuf) -> Result<EndpointStatus, String> {
    off_thread(move || {
        let registry = load_registry(&home_dir)?;
        let id = registry
            .endpoints
            .first()
            .map(|record| record.id.clone())
            .unwrap_or_else(|| "default".into());
        remove_profile(&home_dir, &id)
    })
    .await
}

pub async fn remove_model_endpoint_profile(
    home_dir: PathBuf, id: String,
) -> Result<EndpointStatus, String> {
    off_thread(move || remove_profile(&home_dir, &id)).await
}

pub async fn test_model_endpoint(
    home_dir: PathBuf, endpoint: Endpoint, key: Option<String>,
) -> Result<probe::ProbeReport, String> {
    off_thread(move || {
        let endpoint = endpoint.normalized()?;
        let id = load_registry(&home_dir)?.endpoints.first().map(|record| record.id.clone());
        let key = match key.as_deref().map(str::trim).filter(|key| !key.is_empty()) {
            Some(draft) => Some(keychain::normalized(draft).ok_or("That API key is not valid.")?),
            None => match id {
                Some(id) => helper_key_for(&id, None)?,
                None => None,
            },
        };
        Ok(probe::run(
            endpoint.protocol,
            &endpoint.base_url,
            &endpoint.models[0].id,
            key.as_deref(),
        ))
    })
    .await
}

pub async fn test_model_endpoint_profile(
    endpoint: Endpoint, key: Option<String>, endpoint_id: Option<String>, _home_dir: PathBuf,
) -> Result<probe::ProbeReport, String> {
    off_thread(move || {
        let endpoint = endpoint.normalized()?;
        let id = endpoint_id.as_deref().map(normalized_id).transpose()?;
        let key = match key.as_deref().map(str::trim).filter(|key| !key.is_empty()) {
            Some(draft) => Some(keychain::normalized(draft).ok_or("That API key is not valid.")?),
            None => match id {
                Some(id) => helper_key_for(&id, None)?,
                None => None,
            },
        };
        Ok(probe::run(
            endpoint.protocol,
            &endpoint.base_url,
            &endpoint.models[0].id,
            key.as_deref(),
        ))
    })
    .await
}

#[cfg(target_os = "macos")]
fn restore_keychain_home() {
    // macOS resolves the login keychain from HOME, which Synara isolates for providers.
    unsafe {
        let user = libc::getpwuid(libc::getuid());
        if !user.is_null() && !(*user).pw_dir.is_null() {
            if let Ok(home) = std::ffi::CStr::from_ptr((*user).pw_dir).to_str() {
                if Path::new(home).is_absolute() {
                    std::env::set_var("HOME", home);
                }
            }
        }
    }
}

pub fn run_cli() -> bool {
    if std::env::args().nth(1).as_deref() != Some(KEY_HELPER) {
        return false;
    }
    #[cfg(target_os = "macos")]
    restore_keychain_home();
    let id = std::env::args().nth(2).unwrap_or_else(|| "default".into());
    if normalized_id(&id).is_err() {
        std::process::exit(1);
    }
    match helper_key_for(&id, std::env::var_os(key_variable(&id))) {
        Ok(Some(key)) => {
            println!("{key}");
            std::process::exit(0)
        }
        Ok(None) | Err(_) => std::process::exit(1),
    }
}

#[cfg(test)]
mod tests;
