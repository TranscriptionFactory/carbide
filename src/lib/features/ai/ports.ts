import type {
  AiCliCheckRequest,
  AiCliProbe,
  AiProviderConfig,
} from "$lib/features/ai/domain/ai_types";

export interface AiPort {
  check_cli(input: AiCliCheckRequest): Promise<boolean>;
  detect_cli(input: AiCliCheckRequest): Promise<AiCliProbe>;
  set_api_key(provider_id: string, key: string): Promise<void>;
  delete_api_key(provider_id: string): Promise<void>;
  get_api_key_hint(provider_id: string): Promise<string | null>;
  test_provider(config: AiProviderConfig): Promise<string>;
  open_vault_in_agent(
    config: AiProviderConfig,
    vault_path: string,
  ): Promise<void>;
}
