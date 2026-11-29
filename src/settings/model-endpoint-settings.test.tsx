import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelEndpointSettings } from "./model-endpoint-settings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const SAVED = {
  endpoints: [{
    id: "default",
    name: "Model endpoint",
    endpoint: {
      protocol: "anthropic-messages",
      baseUrl: "https://api.example.com",
      models: [{ id: "claude-x", contextWindow: 200000, maxTokens: 8192, images: true }],
    },
    keySaved: true,
  }],
  selectedId: "default",
  endpoint: {
    protocol: "anthropic-messages",
    baseUrl: "https://api.example.com",
    models: [{ id: "claude-x", contextWindow: 200000, maxTokens: 8192, images: true }],
  },
  keySaved: true,
};
const EMPTY = { endpoints: [], selectedId: null, endpoint: null, keySaved: false };

function statusOf(id: string | null, name: string, endpoint: typeof SAVED.endpoint, keySaved = false) {
  return {
    endpoints: id ? [{ id, name, endpoint, keySaved }] : [],
    selectedId: id,
    endpoint,
    keySaved,
  };
}

function respond(answers: Record<string, unknown>) {
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    const answer = answers[command];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? (answer as () => unknown)() : answer;
  });
}

const calls = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

describe("ModelEndpointSettings", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());
  afterEach(cleanup);

  it("reads the saved endpoint back without ever showing the key", async () => {
    respond({ get_model_endpoint: SAVED });
    render(<ModelEndpointSettings openTab={vi.fn()} />);

    expect(await screen.findByDisplayValue("https://api.example.com")).toBeTruthy();
    expect(screen.getByDisplayValue("claude-x")).toBeTruthy();
    expect(screen.getByDisplayValue("200000")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Accepts images").checked).toBe(true);
    expect(screen.getByText("Saved in the keychain. Enter a new one to replace it.")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("API key").value).toBe("");
    // When Pi asks, and how text tasks reach the endpoint, are stated where it is set up.
    expect(screen.getByText(/In “Ask before outside edits and network”, Pi asks before it edits a file or runs a command; in “Never ask” it doesn’t/)).toBeTruthy();
    expect(screen.getByText(/once you choose one of its models under Providers › Proofreading model\. It isn’t chosen automatically\./)).toBeTruthy();
  });

  it("saves a new endpoint with its key and restarts an idle agent, whichever window runs it", async () => {
    respond({
      get_model_endpoint: EMPTY,
      save_model_endpoint: statusOf("default", "Model endpoint", { ...SAVED.endpoint, protocol: "openai-completions", baseUrl: "https://api.example.com/v1", models: [{ id: "gpt-x", contextWindow: 128000, maxTokens: 16384, images: false }] }, true),
      restart_impact: { agentTurns: 0 },
      synara_restart: undefined,
    });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    const address = await screen.findByLabelText("Address");
    fireEvent.change(address, { target: { value: "https://api.example.com/v1/chat/completions" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "  sk-secret " } });
    fireEvent.change(screen.getByLabelText("Model name"), { target: { value: "gpt-x" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/open Pi and choose a model under api.example.com/)).toBeTruthy();
    expect(calls("save_model_endpoint")[0][1]).toEqual({
      endpoint: {
        protocol: "openai-completions",
        baseUrl: "https://api.example.com/v1/chat/completions",
        models: [{ id: "gpt-x", contextWindow: 128000, maxTokens: 16384, images: false }],
      },
      key: { action: "replace", value: "sk-secret" },
    });
    expect(calls("synara_restart")).toHaveLength(1);
    // The typed key is gone from the page once saved.
    expect(screen.getByLabelText<HTMLInputElement>("API key").value).toBe("");
  });

  it("creates an unnamed custom endpoint instead of reusing the selected one", async () => {
    const custom = {
      ...SAVED.endpoint,
      protocol: "openai-completions" as const,
      baseUrl: "https://custom.example/v1",
      models: [{ id: "custom-model", contextWindow: 128000, maxTokens: 16384, images: false }],
    };
    respond({
      get_model_endpoint: SAVED,
      save_model_endpoint: statusOf("endpoint-new", "Model endpoint", custom),
      restart_impact: { agentTurns: 0 },
      synara_restart: undefined,
    });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByDisplayValue("claude-x");
    fireEvent.click(screen.getByRole("button", { name: "New endpoint" }));
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: custom.baseUrl } });
    fireEvent.change(screen.getByLabelText("Model name"), { target: { value: "custom-model" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(calls("save_model_endpoint")).toHaveLength(1));
    expect(calls("save_model_endpoint")[0][1]).not.toHaveProperty("id");
    expect(calls("save_model_endpoint")[0][1]).not.toHaveProperty("name");
  });

  it("offers the restart instead of stopping a running turn", async () => {
    respond({ get_model_endpoint: SAVED, save_model_endpoint: SAVED, restart_impact: { agentTurns: 1 }, synara_restart: undefined });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByDisplayValue("claude-x");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/which would stop the turn running now/)).toBeTruthy();
    expect(calls("save_model_endpoint")[0][1]).toMatchObject({ key: { action: "keep" } });
    expect(calls("synara_restart")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Restart agent" }));
    await waitFor(() => expect(calls("synara_restart")).toHaveLength(1));
  });

  it("names what Test connection found, from the backend's codes", async () => {
    respond({
      get_model_endpoint: SAVED,
      test_model_endpoint: { passed: ["reach"], problem: "keyRejected", status: 401, detail: "invalid x-api-key" },
    });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByDisplayValue("claude-x");
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    expect(await screen.findByText("The endpoint refused the key.")).toBeTruthy();
    expect(screen.getByText("The endpoint said: invalid x-api-key")).toBeTruthy();
    expect(screen.getAllByLabelText("Passed")).toHaveLength(1);
    // Without a typed key the saved one is used, which the page never holds.
    expect(calls("test_model_endpoint")[0][1]).toMatchObject({ key: null });
  });

  it("refuses token limits that are not whole numbers before asking the host", async () => {
    respond({ get_model_endpoint: SAVED });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    fireEvent.change(await screen.findByDisplayValue("200000"), { target: { value: "lots" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Token limits must be whole numbers.")).toBeTruthy();
    expect(calls("save_model_endpoint")).toHaveLength(0);
  });

  it("removes the endpoint and opens Providers for the Pi runtime", async () => {
    const openTab = vi.fn();
    respond({ get_model_endpoint: SAVED, remove_model_endpoint: EMPTY, restart_impact: { agentTurns: 0 }, synara_restart: undefined });
    render(<ModelEndpointSettings openTab={openTab} />);
    await screen.findByDisplayValue("claude-x");
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));
    expect(openTab).toHaveBeenCalledWith("agent");

    fireEvent.click(screen.getByRole("button", { name: "Remove endpoint" }));
    expect(await screen.findByText("Endpoint removed.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove endpoint" })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Address").value).toBe("");
    // The agent may run in another window, so removing restarts it too.
    expect(calls("synara_restart")).toHaveLength(1);
  });

  it("switches between configured endpoints without mixing their keys", async () => {
    const deepseek = {
      id: "deepseek",
      name: "DeepSeek",
      endpoint: {
        protocol: "openai-completions",
        baseUrl: "https://api.deepseek.com",
        models: [{ id: "deepseek-flash", contextWindow: 1000000, maxTokens: 384000, images: true }],
      },
      keySaved: false,
    };
    respond({ get_model_endpoint: { endpoints: [...SAVED.endpoints, deepseek], selectedId: "default", endpoint: SAVED.endpoint, keySaved: true } });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByDisplayValue("claude-x");
    fireEvent.click(screen.getByRole("button", { name: "Edit DeepSeek" }));

    expect(screen.getByLabelText<HTMLInputElement>("Address").value).toBe("https://api.deepseek.com");
    expect(screen.getByLabelText<HTMLInputElement>("Endpoint name").value).toBe("DeepSeek");
    expect(screen.getByLabelText<HTMLInputElement>("API key").value).toBe("");
    expect(screen.queryByText("Saved in the keychain. Enter a new one to replace it.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Model endpoint" }));
    expect(screen.getByDisplayValue("claude-x")).toBeTruthy();
  });

  it("saves a domestic preset as its own named endpoint instance", async () => {
    const saved = {
      endpoints: [{
        id: "deepseek",
        name: "DeepSeek",
        endpoint: {
          protocol: "openai-completions",
          baseUrl: "https://api.deepseek.com",
          models: [{ id: "deepseek-flash", contextWindow: 1000000, maxTokens: 384000, images: true }],
        },
        keySaved: true,
      }],
      selectedId: "deepseek",
      endpoint: {
        protocol: "openai-completions",
        baseUrl: "https://api.deepseek.com",
        models: [{ id: "deepseek-flash", contextWindow: 1000000, maxTokens: 384000, images: true }],
      },
      keySaved: true,
    };
    respond({ get_model_endpoint: EMPTY, save_model_endpoint: saved, restart_impact: { agentTurns: 0 }, synara_restart: undefined });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByLabelText("Address");
    fireEvent.click(screen.getByRole("button", { name: "DeepSeek" }));
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-deepseek" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(calls("save_model_endpoint")).toHaveLength(1));
    expect(calls("save_model_endpoint")[0][1]).toMatchObject({ id: "deepseek", name: "DeepSeek", key: { action: "replace", value: "sk-deepseek" } });
  });

  it("fills the form from a domestic provider preset, keeping the typed key", async () => {
    respond({ get_model_endpoint: EMPTY });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByLabelText("Address");
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "DeepSeek" }));

    expect(screen.getByLabelText<HTMLInputElement>("Address").value).toBe("https://api.deepseek.com");
    expect(screen.getAllByLabelText<HTMLInputElement>("Model name")[0].value).toBe("deepseek-flash");
    expect(screen.getAllByLabelText<HTMLInputElement>("Context window")[0].value).toBe("1000000");
    expect(screen.getAllByLabelText<HTMLInputElement>("Max output")[0].value).toBe("384000");
    expect(screen.getAllByLabelText<HTMLInputElement>("Accepts images")[0].checked).toBe(true);
    // The preset only fills the endpoint; a key typed before it stays.
    expect(screen.getByLabelText<HTMLInputElement>("API key").value).toBe("sk-secret");
    // And the chosen preset marks itself.
    expect(screen.getByRole("button", { name: "DeepSeek" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Qwen" })).toHaveAttribute("aria-pressed", "false");
  });

  it("fills the Zhipu preset with its OpenAI-compatible gateway", async () => {
    respond({ get_model_endpoint: EMPTY });
    render(<ModelEndpointSettings openTab={vi.fn()} />);
    await screen.findByLabelText("Address");
    fireEvent.click(screen.getByRole("button", { name: "智谱 GLM" }));

    expect(screen.getByLabelText<HTMLInputElement>("Address").value).toBe("https://open.bigmodel.cn/api/paas/v4");
    expect(screen.getAllByLabelText<HTMLInputElement>("Model name")[0].value).toBe("glm-5.3");
    expect(screen.getAllByLabelText<HTMLInputElement>("Context window")[0].value).toBe("1000000");
    expect(screen.getByRole("button", { name: "智谱 GLM" })).toHaveAttribute("aria-pressed", "true");
  });
});
