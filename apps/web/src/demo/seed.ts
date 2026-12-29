/** `scripts/demo-seed.ts` が書き出す見本。 */
export interface DemoSeed {
  readonly sql: readonly string[];
  readonly objects: readonly {
    readonly key: string;
    readonly type: string;
    readonly base64: string;
  }[];
  readonly gists: readonly {
    readonly id: string;
    readonly version: string;
    readonly ownerId: number;
    readonly ownerLogin: string;
    readonly description: string;
    readonly isPublic: boolean;
    readonly files: Record<string, string>;
  }[];
}

export const DEMO_SEED_PATH = "/_demo/seed.json";
