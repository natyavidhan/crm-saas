"use server";

import { revalidatePath } from "next/cache";
import { withCtx } from "@/server/actions/action";
import {
  createCategory,
  createProduct,
  createTaxRate,
  deleteCategory,
  deleteProduct,
  deleteTaxRate,
  searchProducts,
  setProductActive,
  updateCategory,
  updateProduct,
  updateTaxRate,
} from "@/server/services/product.service";

const refresh = () => revalidatePath("/products");

export async function createProductAction(input: unknown) {
  return withCtx(async (ctx) => {
    const p = await createProduct(ctx, input);
    refresh();
    return { id: p.id };
  }, "Product created.");
}

export async function updateProductAction(id: string, input: unknown) {
  return withCtx(async (ctx) => {
    await updateProduct(ctx, String(id), input);
    refresh();
    return null;
  }, "Product updated.");
}

export async function setProductActiveAction(id: string, active: boolean) {
  return withCtx(async (ctx) => {
    await setProductActive(ctx, String(id), Boolean(active));
    refresh();
    return null;
  }, active ? "Product activated." : "Product deactivated.");
}

export async function deleteProductAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteProduct(ctx, String(id));
    refresh();
    return null;
  }, "Product deleted.");
}

/** Product search for the quotation/invoice line-item picker. */
export async function searchProductsAction(q: string) {
  return withCtx((ctx) => searchProducts(ctx, String(q ?? "")));
}

export async function saveCategoryAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const c = id ? await updateCategory(ctx, String(id), input) : await createCategory(ctx, input);
    refresh();
    return { id: c.id };
  }, "Category saved.");
}

export async function deleteCategoryAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteCategory(ctx, String(id));
    refresh();
    return null;
  }, "Category deleted.");
}

export async function saveTaxRateAction(id: string | null, input: unknown) {
  return withCtx(async (ctx) => {
    const t = id ? await updateTaxRate(ctx, String(id), input) : await createTaxRate(ctx, input);
    refresh();
    return { id: t.id };
  }, "Tax rate saved.");
}

export async function deleteTaxRateAction(id: string) {
  return withCtx(async (ctx) => {
    await deleteTaxRate(ctx, String(id));
    refresh();
    return null;
  }, "Tax rate deleted.");
}
