/** Uploads to Backblaze B2 through its S3-compatible API. */
import { missing, type Keys } from './keys'
import { presignUrl } from './presign'
import { BLOG_IMAGE_CACHE_CONTROL, contentTypeFor, VARIANT_KEY_PATTERN } from '../src/pictures/variants'

interface Account { url: string; region: string; bucket?: string | null; capabilities?: string[] }
let account: { keyId: string; key: string; promise: Promise<Account>; expires: number } | undefined

/** Checks the key and asks where the bucket's S3 endpoint is. The answer is kept for a day. */
function authorise(keys: Keys): Promise<Account> {
  const keyId = keys.B2_APPLICATION_KEY_ID!, key = keys.B2_APPLICATION_KEY!
  if (account?.keyId === keyId && account.key === key && account.expires > Date.now()) return account.promise
  const promise = (async () => {
    let r: Response
    try {
      r = await fetch('https://api.backblazeb2.com/b2api/v3/b2_authorize_account', { headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${key}`).toString('base64')}` } })
    } catch (e) { throw new Error(`Couldn’t reach B2: ${(e as Error).message}`) }
    if (!r.ok) throw new Error(`B2 didn’t accept the key (HTTP ${r.status}). Check B2_APPLICATION_KEY_ID and B2_APPLICATION_KEY.`)
    const { apiInfo } = await r.json() as { apiInfo?: { storageApi?: { s3ApiUrl?: string; bucketName?: string | null; capabilities?: string[] } } }
    const url = apiInfo?.storageApi?.s3ApiUrl ?? '', region = /^https:\/\/s3\.([^.]+)\./.exec(url)?.[1]
    if (!region) throw new Error(`B2 gave an unexpected S3 address: ${url || 'none'}`)
    return { url, region, bucket: apiInfo!.storageApi!.bucketName, capabilities: apiInfo!.storageApi!.capabilities }
  })()
  const mine = account = { keyId, key, promise, expires: Date.now() + 24 * 60 * 60 * 1000 }
  promise.catch(() => { if (account === mine) account = undefined })
  return promise
}

/** Throws if uploads with these keys cannot work. */
export async function checkB2(keys: Keys) {
  const { bucket, capabilities } = await authorise(keys)
  if (bucket && bucket !== keys.BUCKET_NAME) throw new Error(`This key is for the bucket ${bucket}, but BUCKET_NAME is ${keys.BUCKET_NAME}.`)
  if (capabilities && !capabilities.includes('writeFiles')) throw new Error('This key isn’t allowed to write files.')
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Uploads one file and returns its public address. Network and server errors are retried twice. */
export async function upload(keys: Keys, key: string, bytes: ArrayBuffer): Promise<string> {
  if (!VARIANT_KEY_PATTERN.test(key)) throw new Error('Unexpected file name.')
  const gone = missing(keys)
  if (gone.length) throw new Error(`B2 isn’t set up: ${gone.join(', ')} missing.`)
  const { url, region } = await authorise(keys)
  const headers = { 'Content-Type': contentTypeFor(key), 'Cache-Control': BLOG_IMAGE_CACHE_CONTROL }
  for (let attempt = 1; ; attempt++) {
    let problem: string
    try {
      const target = presignUrl({
        method: 'PUT', url: `${url}/${keys.BUCKET_NAME}/${key}`, region, headers, expiresSeconds: 15 * 60,
        accessKeyId: keys.B2_APPLICATION_KEY_ID!, secretAccessKey: keys.B2_APPLICATION_KEY!,
      })
      const r = await fetch(target, { method: 'PUT', headers, body: bytes })
      if (r.ok) return keys.BUCKET_URL + key
      problem = `HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`
      if (r.status < 500) attempt = 3
    } catch (e) { problem = (e as Error).message }
    if (attempt >= 3) throw new Error(`Uploading ${key} failed (${problem})`)
    await sleep(1000 * attempt)
  }
}
