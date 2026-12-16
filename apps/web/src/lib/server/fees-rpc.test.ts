import { describe, expect, it, vi } from 'vitest';
import { feesRpc } from './fees-rpc';

type FeesRpcClient = Parameters<typeof feesRpc>[0];
type RpcArgs = Record<string, unknown>;

const RPC_RETURN = { data: { ok: true }, error: null };

class FakeRestClient {
  calls: Array<{ name: string; args: RpcArgs }> = [];

  async rpc(name: string, args: RpcArgs) {
    this.calls.push({ name, args });
    return { data: { name, args }, error: null };
  }
}

class FakeSupabaseClient {
  rest = new FakeRestClient();
  boundThis: unknown = null;

  // Same shape as SupabaseClient.rpc in @supabase/supabase-js 2.118.0: a prototype
  // method that needs `this.rest`. Calling it detached throws before it can resolve.
  async rpc(name: string, args: RpcArgs) {
    this.boundThis = this;
    return this.rest.rpc(name, args);
  }
}

describe('feesRpc', () => {
  it('keeps the supabase client bound when calling a class prototype rpc method', async () => {
    const instance = new FakeSupabaseClient();
    const args = { p_actor_id: 'actor-id', p_action: 'set_photo' };

    const result = await feesRpc(instance as unknown as FeesRpcClient)(
      'admin_manage_student',
      args,
    );

    expect(instance.boundThis).toBe(instance);
    expect(instance.rest.calls).toEqual([{ name: 'admin_manage_student', args }]);
    expect(result).toEqual({ data: { name: 'admin_manage_student', args }, error: null });
  });

  it('forwards name and args to a plain-object rpc mock', async () => {
    const rpc = vi.fn(async () => RPC_RETURN);
    const mock = { rpc };

    const result = await feesRpc(mock as unknown as FeesRpcClient)('admin_manage_fee_head', {
      p_action: 'list',
    });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('admin_manage_fee_head', { p_action: 'list' });
    expect(result).toEqual(RPC_RETURN);
  });
});
