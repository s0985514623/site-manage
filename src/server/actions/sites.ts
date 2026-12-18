"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireUser } from "@/auth";
import * as service from "@/server/sites";
import type { ActionState } from "./helpers";

/** 薄包裝：登入檢查 + FormData 解析 + revalidate／redirect。邏輯在 @/server/sites */

function read(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

function readSite(formData: FormData) {
  return {
    name: read(formData, "name"),
    primaryUrl: read(formData, "primaryUrl"),
    stagingUrl: read(formData, "stagingUrl"),
    cmsType: read(formData, "cmsType"),
    status: read(formData, "status") || "live",
    dnsNote: read(formData, "dnsNote"),
    note: read(formData, "note"),
    sftpHost: read(formData, "sftpHost"),
    sftpPort: read(formData, "sftpPort"),
    sftpUser: read(formData, "sftpUser"),
  };
}

export async function createSite(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser();
  const clientId = read(formData, "clientId");

  const result = await service.createSite({ clientId, ...readSite(formData) }, email);
  if (!result.id) return result;

  revalidatePath(`/clients/${clientId}`);
  redirect(`/sites/${result.id}`);
}

export async function updateSite(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser();
  const id = read(formData, "id");

  const result = await service.updateSite(
    id,
    { ...readSite(formData), monitorEnabled: formData.get("monitorEnabled") === "on" },
    email,
  );
  if (result.error) return result;

  revalidatePath(`/sites/${id}`);
  revalidatePath(`/clients/${result.clientId}`);
  return { ok: true };
}

export async function deleteSite(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = await requireUser();
  const clientId = read(formData, "clientId");

  const result = await service.deleteSite(read(formData, "id"), clientId, email);
  if (result.error) return result;

  revalidatePath(`/clients/${clientId}`);
  redirect(`/clients/${clientId}`);
}
