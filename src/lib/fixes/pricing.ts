import { GetProductsCommand, PricingClient, type Filter } from "@aws-sdk/client-pricing";
import { hubClientConfig } from "../aws";

// The AWS Price List API is free and served from a few regions only; it covers every region.
const pricing = () => new PricingClient(hubClientConfig("us-east-1"));
const HOURS_PER_MONTH = 730;

export interface Price {
  monthly: number;
  vcpu?: string;
  memory?: string;
}

const cache = new Map<string, { at: number; price: Price | null }>();

async function lookup(service: string, filters: Record<string, string>): Promise<Price | null> {
  const key = `${service}|${JSON.stringify(filters)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 86400_000) return hit.price;

  let price: Price | null = null;
  try {
    const resp = await pricing().send(
      new GetProductsCommand({
        ServiceCode: service,
        Filters: Object.entries(filters).map(([Field, Value]): Filter => ({ Type: "TERM_MATCH", Field, Value })),
        MaxResults: 10,
      }),
    );
    for (const raw of resp.PriceList ?? []) {
      const product = JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw));
      const term = Object.values(product.terms?.OnDemand ?? {})[0] as { priceDimensions?: Record<string, { pricePerUnit?: { USD?: string } }> } | undefined;
      const usd = Number(Object.values(term?.priceDimensions ?? {})[0]?.pricePerUnit?.USD);
      if (!usd) continue;
      const attrs = product.product?.attributes ?? {};
      // Some services list an extra product without specs (e.g. RDS "UnusedBox"); prefer the one with them.
      if (!price || (!price.vcpu && attrs.vcpu)) price = { monthly: usd * HOURS_PER_MONTH, vcpu: attrs.vcpu, memory: attrs.memory };
    }
  } catch {
    price = null; // prices are informative only; a missing permission must not block a fix
  }
  cache.set(key, { at: Date.now(), price });
  return price;
}

/** On-demand Linux price. */
export function ec2Price(instanceType: string, region: string) {
  return lookup("AmazonEC2", {
    instanceType,
    regionCode: region,
    operatingSystem: "Linux",
    tenancy: "Shared",
    preInstalledSw: "NA",
    capacitystatus: "Used",
    licenseModel: "No License required",
    productFamily: "Compute Instance",
  });
}

const RDS_ENGINES: Record<string, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  "aurora-postgresql": "Aurora PostgreSQL",
  "aurora-mysql": "Aurora MySQL",
};

export function rdsPrice(instanceClass: string, region: string, engine: string, multiAZ: boolean) {
  const databaseEngine = RDS_ENGINES[engine];
  if (!databaseEngine) return Promise.resolve(null); // licensed engines have many price variants
  return lookup("AmazonRDS", {
    instanceType: instanceClass,
    regionCode: region,
    databaseEngine,
    deploymentOption: multiAZ ? "Multi-AZ" : "Single-AZ",
    productFamily: "Database Instance",
  });
}
