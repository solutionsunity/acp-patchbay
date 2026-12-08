// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Solutions Unity

// One layer's stored choice, read through its schema: a stored value this
// version doesn't take reads as `unset` — what the choice is before anyone
// makes it.
import type { z } from "zod";
import type { KV } from "./kv";

export class PolicyStore<P> {
  constructor(
    private readonly kv: KV,
    private readonly key: string,
    private readonly schema: z.ZodType<P>,
    private readonly unset: P,
  ) {}

  get(): P {
    const parsed = this.schema.safeParse(this.kv.get<unknown>(this.key));
    return parsed.success ? parsed.data : this.unset;
  }

  async set(policy: P): Promise<void> {
    await this.kv.update(this.key, policy);
  }

  async wipe(): Promise<void> {
    await this.kv.update(this.key, undefined);
  }
}
