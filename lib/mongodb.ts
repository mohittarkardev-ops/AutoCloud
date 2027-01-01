import dns from 'dns';
import { MongoClient } from 'mongodb';

if (!process.env.MONGODB_URI) {
  throw new Error('Invalid/Missing environment variable: "MONGODB_URI"');
}

const uri = process.env.MONGODB_URI;

const options = {
  maxPoolSize: 50,
  minPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
};

/**
 * On Windows, Node's default c-ares resolver can refuse `querySrv` (`ECONNREFUSED`)
 * and `dns.setServers()` throws if Next.js has another DNS lookup in flight.
 * An isolated `dns.promises.Resolver` avoids that conflict and resolves Atlas SRV + TXT records.
 */
async function resolveSrvUriWithPublicDns(srvUri: string): Promise<string> {
  const parsed = new URL(srvUri);
  const resolver = new dns.promises.Resolver();
  resolver.setServers(['8.8.8.8', '1.1.1.1']);

  const [srvRecords, txtRecords] = await Promise.all([
    resolver.resolveSrv(`_mongodb._tcp.${parsed.hostname}`),
    resolver.resolveTxt(parsed.hostname).catch(() => [] as string[][]),
  ]);

  const hosts = srvRecords.map((r) => `${r.name}:${r.port}`).join(',');
  const params = new URLSearchParams(parsed.searchParams);
  for (const chunks of txtRecords) {
    const txtParams = new URLSearchParams(chunks.join(''));
    txtParams.forEach((v, k) => {
      if (!params.has(k)) params.set(k, v);
    });
  }
  if (!params.has('tls') && !params.has('ssl')) {
    params.set('tls', 'true');
  }

  const auth = parsed.username
    ? `${encodeURIComponent(decodeURIComponent(parsed.username))}:${encodeURIComponent(decodeURIComponent(parsed.password))}@`
    : '';
  const dbPath = parsed.pathname || '/';
  return `mongodb://${auth}${hosts}${dbPath}?${params.toString()}`;
}

async function connectWithFallback(): Promise<MongoClient> {
  try {
    const c = new MongoClient(uri, options);
    return await c.connect();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (uri.startsWith('mongodb+srv://') && (msg.includes('querySrv') || msg.includes('ECONNREFUSED'))) {
      const directUri = await resolveSrvUriWithPublicDns(uri);
      const fallbackClient = new MongoClient(directUri, options);
      return await fallbackClient.connect();
    }
    throw err;
  }
}

const globalWithMongo = global as typeof globalThis & {
  _mongoClientPromise?: Promise<MongoClient> | null;
};

function getMongoClientPromise(): Promise<MongoClient> {
  if (!globalWithMongo._mongoClientPromise) {
    globalWithMongo._mongoClientPromise = connectWithFallback().catch((err) => {
      globalWithMongo._mongoClientPromise = null;
      throw err;
    });
  }
  return globalWithMongo._mongoClientPromise;
}

// Self-healing PromiseLike so `await clientPromise` retries automatically after any transient DB failure
const clientPromise: Promise<MongoClient> = {
  then: (onFulfilled, onRejected) => getMongoClientPromise().then(onFulfilled, onRejected),
  catch: (onRejected) => getMongoClientPromise().catch(onRejected),
  finally: (onFinally) => getMongoClientPromise().finally(onFinally),
  [Symbol.toStringTag]: 'Promise',
};

export default clientPromise;
