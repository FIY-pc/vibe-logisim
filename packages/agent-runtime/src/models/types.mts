import type { ParameterOverrides } from "./parameters.mts";

/** One model service the user configured: endpoint, protocol, credentials and the model it defaults to. */
export interface ServiceConfig extends ParameterOverrides {
  id: string;
  auth?: "chatgpt";
  account?: { email: string; connected: boolean; planEnabled: boolean };
  name: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  model: string;
  /** A user choice, validated against the deployment when used. */
  effort: string;
  models?: string[];
}
/** A service as the UI sees it: the key replaced by a hint. */
export type PublicService = Omit<ServiceConfig, "apiKey"> & {
  apiKeyHint: string;
};
/** What a conversation remembers about the service it runs on; never a credential. */
export interface ServiceSelection extends Omit<
  ServiceConfig,
  "id" | "name" | "apiKey"
> {
  serviceId: string;
}
