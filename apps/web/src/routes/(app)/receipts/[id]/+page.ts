// CLT-T-105: the receipt is opened from the ledger with a runtime entry id, so there is
// no link for the prerender crawler to follow. Same shape as `settlements/[id]`: a
// serverless-rendered shell, and offline the service worker's `/` fallback serves it.
export const prerender = false;
