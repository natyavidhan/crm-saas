import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BoxIcon } from "lucide-react";
import { requirePageSession } from "@/server/auth/session";
import { can } from "@/server/context";
import { listCategories, listProducts, listTaxRates, productFormOptions } from "@/server/services/product.service";
import { PageHeader } from "@/components/shared/page-header";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearFilters, FilterSelect, Pagination, SearchInput, SortableHead } from "@/components/data/list-controls";
import { EmptyState } from "@/components/data/empty-state";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ProductFormDialog } from "./product-form-dialog";
import { ProductRowActions } from "./product-row-actions";
import { CategoriesManager } from "./categories-manager";
import { TaxRatesManager } from "./tax-rates-manager";

export const metadata: Metadata = { title: "Products" };

const TABS = [
  { key: "products", label: "Products" },
  { key: "categories", label: "Categories" },
  { key: "tax-rates", label: "Tax rates" },
] as const;

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ctx } = await requirePageSession();
  if (!can(ctx, "products.read")) notFound();
  const sp = await searchParams;
  const canManage = can(ctx, "products.manage");
  const tab = canManage && (sp.tab === "categories" || sp.tab === "tax-rates") ? sp.tab : "products";
  const options = await productFormOptions(ctx);

  return (
    <>
      <PageHeader
        title="Products"
        description="Your catalogue for quotations and invoices – prices excl. GST, HSN/SAC codes and default tax rates."
        actions={canManage && tab === "products" ? <ProductFormDialog mode="create" options={options} /> : null}
      >
        {canManage ? (
          <nav aria-label="Catalogue sections" className="-mb-4 flex gap-4 overflow-x-auto">
            {TABS.map((t) => (
              <Link
                key={t.key}
                href={t.key === "products" ? "/products" : `/products?tab=${t.key}`}
                aria-current={tab === t.key ? "page" : undefined}
                className={cn(
                  "border-b-2 border-transparent pb-2 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground",
                  tab === t.key && "border-foreground font-medium text-foreground",
                )}
              >
                {t.label}
              </Link>
            ))}
          </nav>
        ) : null}
      </PageHeader>
      {tab === "products" ? <ProductsTab ctx={ctx} sp={sp} canManage={canManage} options={options} /> : null}
      {tab === "categories" ? <CategoriesTab ctx={ctx} /> : null}
      {tab === "tax-rates" ? <TaxRatesTab ctx={ctx} /> : null}
    </>
  );
}

type PageCtx = Awaited<ReturnType<typeof requirePageSession>>["ctx"];

async function ProductsTab({
  ctx,
  sp,
  canManage,
  options,
}: {
  ctx: PageCtx;
  sp: Record<string, string | undefined>;
  canManage: boolean;
  options: Awaited<ReturnType<typeof productFormOptions>>;
}) {
  const data = await listProducts(ctx, sp);
  const filtered = ["q", "categoryId", "status"].some((k) => sp[k]);
  return (
    <div className="px-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-2 pt-4">
        <SearchInput placeholder="Search name, SKU, HSN/SAC…" />
        <FilterSelect param="categoryId" label="Category" options={options.categories.map((c) => ({ value: c.id, label: c.name }))} allLabel="All categories" />
        <FilterSelect
          param="status"
          label="Status"
          options={[
            { value: "active", label: "Active" },
            { value: "inactive", label: "Inactive" },
          ]}
          allLabel="Active & inactive"
        />
        <ClearFilters keys={["q", "categoryId", "status"]} />
      </div>
      {data.rows.length === 0 ? (
        <div className="py-6">
          <EmptyState
            icon={BoxIcon}
            title={filtered ? "No products match these filters" : "No products yet"}
            description={filtered ? "Try a different search or filter." : "Add the products and services you sell to pick them on quotations and invoices."}
          />
        </div>
      ) : (
        <div className="-mx-4 mt-4 overflow-x-auto sm:mx-0 sm:rounded-lg sm:border">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead field="name" defaultDir="asc" className="pl-4">
                  Product
                </SortableHead>
                <SortableHead field="sku" defaultDir="asc">
                  SKU
                </SortableHead>
                <TableHead>Category</TableHead>
                <TableHead>HSN/SAC</TableHead>
                <SortableHead field="unitPrice" className="text-right">
                  Unit price
                </SortableHead>
                <TableHead>Tax</TableHead>
                <TableHead>Status</TableHead>
                {canManage ? (
                  <TableHead className="pr-4 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((p) => (
                <TableRow key={p.id} className={cn(!p.isActive && "text-muted-foreground")}>
                  <TableCell className="max-w-80 pl-4">
                    <span className="block truncate font-medium">{p.name}</span>
                    {p.description ? <span className="block truncate text-xs text-muted-foreground">{p.description}</span> : null}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{p.sku}</TableCell>
                  <TableCell className="text-sm">{p.category?.name ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="font-mono text-xs">{p.hsnSac ?? <span className="font-sans text-warning">Missing</span>}</TableCell>
                  <TableCell className="text-right tabular">
                    {formatMoney(p.unitPrice.toFixed(2), p.currency, { decimals: 2 })}
                    <span className="block text-xs text-muted-foreground">per {p.unit}</span>
                  </TableCell>
                  <TableCell className="text-sm">{p.taxRate?.name ?? <span className="text-muted-foreground">No tax rate</span>}</TableCell>
                  <TableCell>{p.isActive ? <Badge className="rounded-md bg-success/15 text-success">Active</Badge> : <Badge variant="outline" className="rounded-md">Inactive</Badge>}</TableCell>
                  {canManage ? (
                    <TableCell className="pr-4">
                      <div className="flex justify-end gap-1">
                        <ProductFormDialog
                          mode="edit"
                          options={options}
                          product={{
                            id: p.id,
                            name: p.name,
                            sku: p.sku,
                            categoryId: p.categoryId,
                            description: p.description,
                            unitPrice: p.unitPrice.toFixed(2),
                            unit: p.unit,
                            hsnSac: p.hsnSac,
                            taxRateId: p.taxRateId,
                            isActive: p.isActive,
                          }}
                        />
                        <ProductRowActions id={p.id} name={p.name} isActive={p.isActive} />
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pagination page={data.page} pageSize={data.pageSize} total={data.total} />
    </div>
  );
}

async function CategoriesTab({ ctx }: { ctx: PageCtx }) {
  const categories = await listCategories(ctx);
  return (
    <div className="max-w-3xl px-4 py-4 sm:px-6">
      <CategoriesManager categories={categories.map((c) => ({ id: c.id, name: c.name, description: c.description, products: c._count.products }))} />
    </div>
  );
}

async function TaxRatesTab({ ctx }: { ctx: PageCtx }) {
  const rates = await listTaxRates(ctx);
  return (
    <div className="max-w-4xl px-4 py-4 sm:px-6">
      <TaxRatesManager
        rates={rates.map((r) => ({
          id: r.id,
          name: r.name,
          rate: r.rate.toFixed(2),
          isGst: r.isGst,
          isDefault: r.isDefault,
          isActive: r.isActive,
          usage: r._count.products + r._count.quotationItems + r._count.invoiceItems,
        }))}
      />
    </div>
  );
}
