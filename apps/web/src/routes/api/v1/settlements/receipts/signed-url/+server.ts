import type { RequestHandler } from '@sveltejs/kit';
import { getCallerContext } from '$lib/server/auth';
import { getServiceSupabase } from '$lib/server/supabase';
import { validateReceiptPath } from '$lib/settlements/receipt-validation';
import { hasCenterPrefix, isLegacyPathReferencedByCenter } from '$lib/server/storage-scope';

export const GET: RequestHandler = async (event) => {
  const caller = await getCallerContext(event);
  if (caller.role !== 'admin' && caller.role !== 'owner') {
    return new Response(
      JSON.stringify({ error: 'unauthorized', reason: 'Admin or Owner required' }),
      { status: 403 },
    );
  }

  const path = event.url.searchParams.get('path');
  if (!path || !validateReceiptPath(path)) {
    return new Response(
      JSON.stringify({
        error: 'invalid_path',
        message: 'Path traversal or malformed path rejected',
      }),
      { status: 400 },
    );
  }

  const supabase = getServiceSupabase();

  // Own prefix, or a legacy path this center's payment rows actually name.
  // Anything else is 404 so another center's file cannot be probed.
  const owned =
    hasCenterPrefix(path, caller.centerId) ||
    (caller.centerId !== null &&
      (await isLegacyPathReferencedByCenter(
        supabase,
        'settlement_payments',
        path,
        caller.centerId,
      )));
  if (!owned) {
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
  }

  const { data, error } = await supabase.storage.from('receipts').createSignedUrl(path, 900); // 15 minutes TTL (PRD §8.4, §13)

  if (error || !data?.signedUrl) {
    return new Response(JSON.stringify({ error: error?.message || 'Signed URL creation failed' }), {
      status: 500,
    });
  }

  return new Response(JSON.stringify({ signedUrl: data.signedUrl }), { status: 200 });
};
