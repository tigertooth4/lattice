use super::*;
use crate::test_support::TempDir;

const EXE: &str = "/Applications/Lattice.app/Contents/MacOS/lattice";

fn model(id: &str) -> EndpointModel {
    EndpointModel { id: id.into(), context_window: 128_000, max_tokens: 16_384, images: false }
}

fn endpoint(protocol: Protocol, base_url: &str, models: Vec<EndpointModel>) -> Endpoint {
    Endpoint { protocol, base_url: base_url.into(), models }
}

fn save(
    home: &Path, executable: &Path, draft: Endpoint, key: KeyUpdate,
) -> Result<EndpointStatus, String> {
    save_profile(
        home,
        executable,
        Some("default".into()),
        Some("Model endpoint".into()),
        draft,
        key,
    )
}

fn models(home: &Path, id: &str) -> Value {
    read_json(&endpoint_dir(home, id).join(MODELS_FILE)).unwrap().expect("models.json")
}

fn registry(home: &Path) -> Registry {
    load_registry(home).unwrap()
}

#[test]
fn base_urls_lose_the_paths_pi_adds_itself() {
    let cases = [
        (
            Protocol::OpenAiCompletions,
            " https://api.example.com/v1/ ",
            "https://api.example.com/v1",
        ),
        (
            Protocol::OpenAiCompletions,
            "https://api.example.com/v1/chat/completions",
            "https://api.example.com/v1",
        ),
        (
            Protocol::OpenAiResponses,
            "https://api.example.com/v1/responses",
            "https://api.example.com/v1",
        ),
        (
            Protocol::AnthropicMessages,
            "https://api.example.com/v1/messages",
            "https://api.example.com",
        ),
        (
            Protocol::AnthropicMessages,
            "https://proxy.example.com/anthropic/v1",
            "https://proxy.example.com/anthropic",
        ),
        (Protocol::AnthropicMessages, "https://api.example.com", "https://api.example.com"),
        (
            Protocol::Google,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent",
            "https://generativelanguage.googleapis.com/v1beta",
        ),
        (
            Protocol::Google,
            "https://generativelanguage.googleapis.com/v1beta/models",
            "https://generativelanguage.googleapis.com/v1beta",
        ),
        (Protocol::OpenAiCompletions, "http://localhost:11434/v1", "http://localhost:11434/v1"),
    ];
    for (protocol, input, expected) in cases {
        assert_eq!(normalized_base_url(protocol, input).as_deref(), Ok(expected), "{input}");
    }
    for bad in [
        "",
        "api.example.com",
        "ftp://example.com",
        "https://a.com/v1?key=1",
        "https://u:p@a.com",
        "https://a.com/#x",
    ] {
        assert!(normalized_base_url(Protocol::OpenAiCompletions, bad).is_err(), "{bad}");
    }
}

#[test]
fn endpoints_need_distinct_plain_model_names_and_sane_limits() {
    let ok = endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model(" gpt-x ")]);
    assert_eq!(ok.normalized().unwrap().models[0].id, "gpt-x");
    let too_many = (0..=MAX_MODELS).map(|i| model(&format!("m{i}"))).collect();
    let bad_limits = EndpointModel { max_tokens: 200_000, ..model("m") };
    for models in
        [vec![], too_many, vec![model("two words")], vec![model("m"), model("m")], vec![bad_limits]]
    {
        assert!(endpoint(Protocol::OpenAiCompletions, "https://a.com", models)
            .normalized()
            .is_err());
    }
}

#[test]
fn the_key_command_quotes_the_executable_for_sh() {
    assert_eq!(
        key_command_for(Path::new(EXE), false, "deepseek"),
        format!("!'{EXE}' agent-endpoint-key deepseek")
    );
    assert_eq!(
        key_command_for(Path::new("/a/it's/x"), false, "default"),
        r"!'/a/it'\''s/x' agent-endpoint-key default"
    );
}

/// Intent: LATT-286 windows-agent; Pi runs the key command in Git Bash or
/// `cmd.exe`, and only double quotes work in both.
#[test]
fn the_key_command_on_windows_uses_double_quotes_and_forward_slashes() {
    let path = Path::new(r"C:\Users\Ada Lovelace\AppData\Local\Lattice\research-writer.exe");
    assert_eq!(
        key_command_for(path, true, "deepseek"),
        r#"!"C:/Users/Ada Lovelace/AppData/Local/Lattice/research-writer.exe" agent-endpoint-key deepseek"#
    );
}

#[test]
fn endpoint_ids_have_distinct_linux_key_variables() {
    assert_ne!(key_variable("a-b"), key_variable("a_b"));
    assert_ne!(key_variable("deepseek"), key_variable("DeepSeek"));
}

#[test]
fn saving_keeps_each_key_out_of_models_json() {
    let home = TempDir::new("model-endpoint");
    let draft =
        endpoint(Protocol::OpenAiCompletions, "https://api.example.com/v1/", vec![model("gpt-x")]);
    let status =
        save(&home, Path::new(EXE), draft, KeyUpdate::Replace(" sk-secret ".into())).unwrap();
    assert!(status.key_saved);
    assert_eq!(status.endpoint.unwrap().base_url, "https://api.example.com/v1");
    assert_eq!(keychain::read("default").unwrap().as_deref(), Some("sk-secret"));

    let text = serde_json::to_string(&models(&home, "default")).unwrap();
    assert!(!text.contains("sk-secret"));
    let entry = &models(&home, "default")["providers"]["lattice_default"];
    assert_eq!(entry["apiKey"], key_command(Path::new(EXE), "default"));
    assert_eq!(entry["api"], "openai-completions");
    assert_eq!(entry["name"], "Model endpoint");
    assert_eq!(
        entry["models"][0],
        json!({"id": "gpt-x", "contextWindow": 128000, "maxTokens": 16384, "input": ["text"]})
    );
}

#[test]
fn endpoints_keep_separate_keys_and_pi_directories() {
    let home = TempDir::new("model-endpoint");
    save(
        &home,
        Path::new(EXE),
        endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("a")]),
        KeyUpdate::Replace("key-a".into()),
    )
    .unwrap();
    save_profile(
        &home,
        Path::new(EXE),
        Some("deepseek".into()),
        Some("DeepSeek".into()),
        endpoint(
            Protocol::OpenAiCompletions,
            "https://api.deepseek.com",
            vec![model("deepseek-flash")],
        ),
        KeyUpdate::Replace("key-d".into()),
    )
    .unwrap();

    assert_eq!(keychain::read("default").unwrap().as_deref(), Some("key-a"));
    assert_eq!(keychain::read("deepseek").unwrap().as_deref(), Some("key-d"));
    assert_eq!(registry(&home).endpoints.len(), 2);
    assert_eq!(
        models(&home, "default")["providers"]["lattice_default"]["baseUrl"],
        "https://a.com/v1"
    );
    assert_eq!(
        models(&home, "deepseek")["providers"]["lattice_deepseek"]["baseUrl"],
        "https://api.deepseek.com"
    );
    assert!(!models(&home, "deepseek").to_string().contains("key-d"));
}

#[test]
fn keep_and_remove_follow_the_selected_endpoint_key() {
    let home = TempDir::new("model-endpoint");
    let draft = || endpoint(Protocol::AnthropicMessages, "http://localhost:8080", vec![model("m")]);
    assert!(!save(&home, Path::new(EXE), draft(), KeyUpdate::Keep).unwrap().key_saved);
    assert_eq!(models(&home, "default")["providers"]["lattice_default"]["apiKey"], NO_KEY);

    save(&home, Path::new(EXE), draft(), KeyUpdate::Replace("k1".into())).unwrap();
    assert!(save(&home, Path::new(EXE), draft(), KeyUpdate::Keep).unwrap().key_saved);
    assert_eq!(keychain::read("default").unwrap().as_deref(), Some("k1"));

    assert!(!save(&home, Path::new(EXE), draft(), KeyUpdate::Remove).unwrap().key_saved);
    assert_eq!(keychain::read("default").unwrap(), None);
    assert!(save(&home, Path::new(EXE), draft(), KeyUpdate::Replace("\n".into())).is_err());
}

#[test]
fn saving_preserves_fields_lattice_does_not_own() {
    let home = TempDir::new("model-endpoint");
    let dir = endpoint_dir(&home, "default");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(MODELS_FILE), json!({
        "providers": {
            "lattice_default": {
                "compat": {"supportsDeveloperRole": false},
                "models": [
                    {"id": "kept", "name": "Kept by hand", "reasoning": true, "contextWindow": 1},
                    {"id": "dropped", "reasoning": true}
                ]
            }
        }
    }).to_string()).unwrap();
    let draft = endpoint(
        Protocol::OpenAiCompletions,
        "https://a.com/v1",
        vec![model("kept"), model("new")],
    );
    save(&home, Path::new(EXE), draft, KeyUpdate::Keep).unwrap();
    let entry = &models(&home, "default")["providers"]["lattice_default"];
    assert_eq!(entry["compat"]["supportsDeveloperRole"], false);
    assert_eq!(entry["models"][0]["reasoning"], true);
    assert_eq!(entry["models"][0]["name"], "Kept by hand");
    assert_eq!(entry["models"][0]["contextWindow"], 128_000);
    assert_eq!(
        entry["models"][1],
        json!({"id": "new", "contextWindow": 128000, "maxTokens": 16384, "input": ["text"]})
    );
}

#[test]
fn status_reads_pi_defaults_and_reports_only_saved_keys() {
    let home = TempDir::new("model-endpoint");
    home.write(
        "pi-agent/models.json",
        json!({"providers": {
            "other": {"models": []},
            "lattice": {
                "api": "google-generative-ai",
                "baseUrl": "https://g.example/v1beta",
                "apiKey": "!x agent-endpoint-key",
                "models": [{"id": "gem", "input": ["text", "image"]}]
            }
        }})
        .to_string(),
    );
    let migrated = load_registry(&home).unwrap();
    assert_eq!(migrated.endpoints[0].id, "default");
    assert_eq!(migrated.endpoints[0].endpoint.protocol, Protocol::Google);
    assert_eq!(
        migrated.endpoints[0].endpoint.models,
        vec![EndpointModel { images: true, ..model("gem") }]
    );
    assert!(!status_of(&migrated, None).key_saved);
    sync_pi_configs(&home, Path::new(EXE), &migrated).unwrap();
    let legacy = read_json(&home.join("pi-agent/models.json")).unwrap().unwrap();
    assert!(legacy["providers"].get("lattice").is_none());
    assert_eq!(legacy["providers"]["other"]["models"], json!([]));
}

#[test]
fn removing_forgets_only_the_selected_endpoint() {
    let home = TempDir::new("model-endpoint");
    save(
        &home,
        Path::new(EXE),
        endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("m")]),
        KeyUpdate::Replace("k".into()),
    )
    .unwrap();
    save_profile(
        &home,
        Path::new(EXE),
        Some("deepseek".into()),
        Some("DeepSeek".into()),
        endpoint(Protocol::OpenAiCompletions, "https://api.deepseek.com", vec![model("d")]),
        KeyUpdate::Replace("kd".into()),
    )
    .unwrap();
    remove_profile(&home, "deepseek").unwrap();
    assert_eq!(keychain::read("deepseek").unwrap(), None);
    assert_eq!(keychain::read("default").unwrap().as_deref(), Some("k"));
    assert_eq!(registry(&home).endpoints.len(), 1);
    assert!(!endpoint_dir(&home, "deepseek").exists());
    assert!(endpoint_dir(&home, "default").exists());
}

fn env_of(command: &Command, name: &str) -> Option<std::ffi::OsString> {
    command
        .get_envs()
        .find(|(key, _)| *key == name)
        .and_then(|(_, value)| value.map(std::ffi::OsStr::to_os_string))
}

#[test]
fn the_sidecar_gets_one_pi_instance_per_endpoint() {
    let home = TempDir::new("model-endpoint");
    home.write(
        "userdata/settings.json",
        json!({
            "revision": 7,
            "migrationVersion": 3,
            "settings": {
                "theme": "dark",
                "providerInstances": {
                    "other": {"driver": "codex", "displayName": "Keep me"},
                    "lattice_stale": {"driver": "pi", "displayName": "Managed"}
                }
            }
        })
        .to_string(),
    );
    let mut command = Command::new("true");
    command.env("PI_CODING_AGENT_DIR", "inherited");
    configure_sidecar(&mut command, &home, Path::new(EXE));
    assert_eq!(env_of(&command, "PI_CODING_AGENT_DIR"), None);
    let settings = read_json(&home.join(SETTINGS_FILE)).unwrap().unwrap();
    assert_eq!(settings["revision"], 7);
    assert_eq!(settings["migrationVersion"], 3);
    assert_eq!(settings["settings"]["theme"], "dark");
    assert!(settings["settings"]["providerInstances"].get("lattice_stale").is_none());
    assert!(settings["settings"]["providerInstances"].get("other").is_some());

    save(
        &home,
        Path::new(EXE),
        endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("m")]),
        KeyUpdate::Replace("k".into()),
    )
    .unwrap();
    save_profile(
        &home,
        Path::new(EXE),
        Some("deepseek".into()),
        Some("DeepSeek".into()),
        endpoint(Protocol::OpenAiCompletions, "https://api.deepseek.com", vec![model("d")]),
        KeyUpdate::Keep,
    )
    .unwrap();
    configure_sidecar(&mut command, &home, Path::new(EXE));
    assert_eq!(env_of(&command, "PI_CODING_AGENT_DIR"), None);
    assert_eq!(
        models(&home, "default")["providers"]["lattice_default"]["apiKey"],
        key_command(Path::new(EXE), "default")
    );
    let settings = read_json(&home.join(SETTINGS_FILE)).unwrap().unwrap();
    let instances = settings["settings"]["providerInstances"].as_object().unwrap();
    assert_eq!(instances["lattice_default"]["driver"], "pi");
    assert_eq!(instances["lattice_default"]["config"]["latticeProvider"], "custom");
    assert_eq!(instances["lattice_deepseek"]["displayName"], "DeepSeek");
    assert_eq!(instances["lattice_deepseek"]["config"]["latticeProvider"], "deepseek");
    assert_eq!(
        instances["lattice_deepseek"]["config"]["agentDir"],
        endpoint_dir(&home, "deepseek").to_string_lossy().as_ref()
    );

    let mut settings = read_json(&home.join(SETTINGS_FILE)).unwrap().unwrap();
    settings["settings"]["defaultProvider"] = json!("pi");
    settings["settings"]["defaultProviderInstanceId"] = json!("lattice_deepseek");
    std::fs::write(home.join(SETTINGS_FILE), serde_json::to_vec(&settings).unwrap()).unwrap();
    remove_profile(&home, "deepseek").unwrap();
    configure_sidecar(&mut command, &home, Path::new(EXE));
    let settings = read_json(&home.join(SETTINGS_FILE)).unwrap().unwrap();
    assert!(settings["settings"]["providerInstances"].get("lattice_deepseek").is_none());
    assert!(settings["settings"]["providerInstances"].get("lattice_default").is_some());
    assert_eq!(settings["settings"]["defaultProviderInstanceId"], "lattice_default");
}

#[test]
fn a_keyless_endpoint_keeps_its_placeholder_when_the_app_moves() {
    let home = TempDir::new("model-endpoint");
    save(
        &home,
        Path::new("/old/lattice"),
        endpoint(Protocol::OpenAiCompletions, "http://localhost:1234/v1", vec![model("m")]),
        KeyUpdate::Keep,
    )
    .unwrap();
    configure_sidecar(&mut Command::new("true"), &home, Path::new(EXE));
    assert_eq!(models(&home, "default")["providers"]["lattice_default"]["apiKey"], NO_KEY);
}

#[test]
fn a_key_the_keychain_lost_is_not_reported_or_kept() {
    let home = TempDir::new("model-endpoint");
    let draft = || endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("m")]);
    save(&home, Path::new(EXE), draft(), KeyUpdate::Replace("k".into())).unwrap();
    keychain::remove("default").unwrap();
    assert!(!status_of(&registry(&home), None).key_saved);
    assert!(!save(&home, Path::new(EXE), draft(), KeyUpdate::Keep).unwrap().key_saved);
    assert_eq!(models(&home, "default")["providers"]["lattice_default"]["apiKey"], NO_KEY);
}

fn written_anywhere(dir: &Path, needle: &str) -> bool {
    std::fs::read_dir(dir).into_iter().flatten().flatten().any(|entry| {
        let path = entry.path();
        if path.is_dir() {
            return written_anywhere(&path, needle);
        }
        std::fs::read(&path).is_ok_and(|bytes| {
            bytes.windows(needle.len()).any(|window| window == needle.as_bytes())
        })
    })
}

#[cfg(target_os = "linux")]
#[test]
fn the_linux_sidecar_passes_each_key_in_its_own_environment_variable() {
    let home = TempDir::new("model-endpoint");
    save(
        &home,
        Path::new(EXE),
        endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("m")]),
        KeyUpdate::Replace("sk-default".into()),
    )
    .unwrap();
    save_profile(
        &home,
        Path::new(EXE),
        Some("deepseek".into()),
        Some("DeepSeek".into()),
        endpoint(Protocol::OpenAiCompletions, "https://api.deepseek.com", vec![model("d")]),
        KeyUpdate::Replace("sk-deepseek".into()),
    )
    .unwrap();
    let mut command = Command::new("true");
    command.env(KEY_VARIABLE, "inherited").env(key_variable("deepseek"), "inherited");
    configure_sidecar(&mut command, &home, Path::new(EXE));
    assert_eq!(env_of(&command, KEY_VARIABLE), Some("sk-default".into()));
    assert_eq!(env_of(&command, &key_variable("default")), Some("sk-default".into()));
    assert_eq!(env_of(&command, &key_variable("deepseek")), Some("sk-deepseek".into()));
    assert!(!written_anywhere(&home, "sk-default"));
    assert!(!written_anywhere(&home, "sk-deepseek"));
}

#[cfg(not(target_os = "linux"))]
#[test]
fn the_sidecar_never_gets_endpoint_keys_off_linux() {
    let home = TempDir::new("model-endpoint");
    save(
        &home,
        Path::new(EXE),
        endpoint(Protocol::OpenAiCompletions, "https://a.com/v1", vec![model("m")]),
        KeyUpdate::Replace("sk-keychain-only".into()),
    )
    .unwrap();
    let mut command = Command::new("true");
    configure_sidecar(&mut command, &home, Path::new(EXE));
    assert!(command
        .get_envs()
        .all(|(_, value)| value.is_none_or(|value| value != "sk-keychain-only")));
    assert!(!written_anywhere(&home, "sk-keychain-only"));
}

#[test]
fn the_helper_prints_the_passed_key_only_on_linux() {
    keychain::save("default", "from-keychain").unwrap();
    let expected = if cfg!(target_os = "linux") { "from-lattice" } else { "from-keychain" };
    assert_eq!(helper_key(Some(" from-lattice ".into())).unwrap().as_deref(), Some(expected));
    assert_eq!(helper_key(None).unwrap().as_deref(), Some("from-keychain"));
    keychain::remove("default").unwrap();
    assert_eq!(helper_key(None).unwrap(), None);
}
