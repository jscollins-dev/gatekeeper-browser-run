import {
  DurableObject,
  RpcStub,
  RpcTarget,
  WorkerEntrypoint,
} from "cloudflare:workers";
import { skipRpcValidation, validateRpc } from "capnweb-validate";
import type {
  AccountDescription,
  AgentCatalog,
  ApprovalQueue,
  Gatekeeper,
  GatekeeperConnectCallback,
  GatekeeperConnectOptions,
  GatekeeperUser,
  GatekeeperUserVerifier,
  ResourceConfiguratorFrame,
  ResourceDescription,
  SupportedResource,
  VendorDescription,
} from "@gadgets/workshop-shared/gatekeeper";
import type { BrowserSession, BrowserViewport, ImageResult, RenderedText } from "./types.js";
import { type PolicyConfig, checkUrl, checkViewport, dayKey, parseCap, parsePolicy } from "./policy.js";
import { captureScreenshot, captureText } from "./browser.js";
import TYPES_CODE from "./types-code.js";

const CUSTOM_ICON = {
  url:
    "data:image/svg+xml," +
    encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 256 256' fill='none' stroke='currentColor' stroke-width='20'><path d='M52 72h152v112H52z'/><path d='m52 88 76 52 76-52'/></svg>",
    ),
};

type ObservationQueue = Pick<ApprovalQueue, "authorizeObservation"> &
  Partial<{ [Symbol.dispose](): void }>;

export function describeCustomVendor(): VendorDescription {
  return {
    displayName: "Browser (read-only)",
    url: "https://github.com/jscollins-dev/gatekeeper-browser-run",
    logo: CUSTOM_ICON,
    color: "#e8f2ff",
    tagline: "Read-only screenshots and page text, allowlisted by host",
    description:
      "Screenshot and read the text of allowlisted public pages through Cloudflare Browser Run. Capture only: no clicking, forms or logins. Daily call cap.",
    autoProvisionsAccount: true,
    providesAuth: false,
  };
}

export function describeCustomAccount(): AccountDescription {
  return {
    displayName: "Browser (read-only)",
    avatar: CUSTOM_ICON,
    singleton: { tsType: "BrowserSession" },
  };
}

/** Counts one call against the daily cap; throws when the cap is spent. */
export type CallCounter = () => Promise<void>;

@validateRpc()
export class CustomSessionImpl extends RpcTarget implements BrowserSession {
  readonly #approvalQueue: ObservationQueue;
  readonly #browser: Fetcher;
  readonly #count: CallCounter;
  readonly #policy: PolicyConfig;

  constructor(approvalQueue: ObservationQueue, browser: Fetcher, count: CallCounter, policy: PolicyConfig) {
    super();
    this.#policy = policy;
    this.#approvalQueue = approvalQueue;
    this.#browser = browser;
    this.#count = count;
  }

  async screenshot(url: string, viewport: BrowserViewport): Promise<ImageResult> {
    const target = checkUrl(url, this.#policy);
    const size = checkViewport(viewport);
    await this.#count();
    await this.#approvalQueue.authorizeObservation({
      title: `Screenshot ${target.hostname} (${size})`,
      description: `Render ${target.toString()} in a headless browser at the ${size} viewport and return a PNG.`,
      // Public pages on the allowlisted hosts: the same for everyone, so no resource restricts who may see them.
      subresources: [],
    });
    return captureScreenshot(this.#browser, target, size);
  }

  async renderText(url: string): Promise<RenderedText> {
    const target = checkUrl(url, this.#policy);
    await this.#count();
    await this.#approvalQueue.authorizeObservation({
      title: `Read text of ${target.hostname}`,
      description: `Render ${target.toString()} in a headless browser and return its visible text.`,
      subresources: [],
    });
    return captureText(this.#browser, target);
  }

  [Symbol.dispose](): void {
    this.#approvalQueue[Symbol.dispose]?.();
  }
}

@validateRpc()
export class CustomGatekeeper extends DurableObject<Cloudflare.Env> implements Gatekeeper<BrowserSession> {
  async describe(): Promise<ResourceDescription> {
    return {
      url: "custom://browser-read-only",
      title: "Browser (read-only)",
      snippet: "Screenshot and read the text of allowlisted pages.",
      suggestedBindingName: "BROWSER",
      tsType: "BrowserSession",
    };
  }

  async getTypeScriptTypes(): Promise<string> {
    return TYPES_CODE;
  }

  async getAutoApprovableActions(): Promise<[]> {
    return [];
  }

  /** No catalog: the session's types say everything there is to know. */
  async getAgentCatalog(): Promise<AgentCatalog | null> {
    return null;
  }

  async startSession(approvalQueue: RpcStub<ApprovalQueue>): Promise<BrowserSession> {
    const cap = parseCap(this.env.DAILY_CAP);
    const count: CallCounter = async () => {
      const key = dayKey(new Date());
      const used = (await this.ctx.storage.get<number>(key)) ?? 0;
      if (used >= cap) {
        throw new Error(`Refused: the daily browser call cap (${cap}) is spent. It resets at 00:00 UTC.`);
      }
      await this.ctx.storage.put(key, used + 1);
    };
    return new CustomSessionImpl(approvalQueue.dup(), this.env.BROWSER, count, parsePolicy(this.env));
  }

  /**
   * Allows every observer: no read reports a subresource. A real integration checks each observer's
   * own access to every subresource here, and throws when it cannot tell.
   */
  async verifyObserverAccess(
    observers: { id: string; verifier: Fetcher<GatekeeperUserVerifier> }[],
    _subresources: string[],
  ): Promise<{ allowedObserverIds: string[] }> {
    return { allowedObserverIds: observers.map((observer) => observer.id) };
  }

  /** No read was ever made without reporting its subresources, so there is no history to export. */
  async getHistoricalSubresources(): Promise<string[]> {
    return [];
  }

  /** Compatibility only: observers are authorized per read, in verifyObserverAccess(). */
  async addObserver(_id: string, _user: Fetcher<GatekeeperUserVerifier>): Promise<void> {}
  /** Compatibility only: there is no observer state to remove. */
  async removeObserver(_id: string): Promise<void> {}

  async applyAction(action: number): Promise<void> {
    throw new Error(`Custom Gatekeeper has no actions (${action}).`);
  }

  async rejectAction(_action: number): Promise<void> {}

  async revertAction(_action: number): Promise<void> {
    throw new Error("Custom Gatekeeper has no actions to revert.");
  }
}

@validateRpc()
export class CustomAccount extends WorkerEntrypoint<Cloudflare.Env> implements GatekeeperUser {
  async describe(): Promise<AccountDescription> {
    return describeCustomAccount();
  }

  async getSingletonGatekeeperClass(): Promise<DurableObjectClass<Gatekeeper<BrowserSession>>> {
    return this.ctx.exports.CustomGatekeeper({});
  }

  async getSupportedResources(): Promise<SupportedResource[]> {
    return [];
  }

  getGatekeeperClassFor(_url: string): never {
    throw new Error("Custom Gatekeeper has no URL-addressed resources.");
  }

  startResourceConfigurator(_resourceUrlPattern: string): Promise<ResourceConfiguratorFrame> {
    throw new Error("Custom Gatekeeper has no URL-addressed resources.");
  }

  async ensureResources(_resourceTypeIds: string[]): Promise<{ url?: string }> {
    return {};
  }

  async revoke(): Promise<void> {}

  reconnect(): Promise<{ url: string }> {
    throw new Error("Custom Gatekeeper has no credentials to reconnect.");
  }

  commitReconnect(_stageId: string): Promise<void> {
    throw new Error("Custom Gatekeeper is auto-provisioned and has no connect flow.");
  }

  async getAuthenticatedEmail(): Promise<string | null> {
    return null;
  }

  @skipRpcValidation()
  async getVerifier(): Promise<Fetcher<GatekeeperUserVerifier>> {
    return this.ctx.exports.CustomVerifier({});
  }
}

@validateRpc()
export class CustomVerifier extends WorkerEntrypoint<Cloudflare.Env> implements GatekeeperUserVerifier {
  verify(): void {}
}

@validateRpc()
export class GatekeeperVendor extends WorkerEntrypoint<Cloudflare.Env> {
  async describe(): Promise<VendorDescription> {
    return describeCustomVendor();
  }

  @skipRpcValidation()
  async createAccount(): Promise<Fetcher<GatekeeperUser>> {
    return this.ctx.exports.CustomAccount({});
  }

  connectAccount(
    _callback: Fetcher<GatekeeperConnectCallback>,
    _options?: GatekeeperConnectOptions,
  ): Promise<{ url: string }> {
    throw new Error("Custom Gatekeeper is auto-provisioned and has no connect flow.");
  }

  async getSupportedResources(_options?: { userId?: string }): Promise<SupportedResource[]> {
    return [];
  }

  async getTypeScriptTypes(): Promise<string> {
    return TYPES_CODE;
  }
}
