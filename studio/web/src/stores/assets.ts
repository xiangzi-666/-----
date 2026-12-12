import { defineStore } from 'pinia';
import { ref } from 'vue';
import {
  fetchResources,
  fetchResourceDetail,
  uploadResource,
  updateResource,
  registerResource,
  deleteResource,
  type ResourceItem,
} from '../api/client';

export const useAssetsStore = defineStore('assets', () => {
  const items = ref<ResourceItem[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const selectedDetail = ref<ResourceItem | null>(null);
  const detailLoading = ref(false);

  async function load(silent = false) {
    if (!silent) loading.value = true;
    error.value = null;
    try {
      const data = await fetchResources('all');
      items.value = Array.isArray(data) ? data : [];
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      loading.value = false;
    }
  }

  async function loadDetail(item: ResourceItem) {
    selectedDetail.value = item;
    detailLoading.value = true;
    try {
      const full = await fetchResourceDetail(item.id);
      if (full) {
        selectedDetail.value = full;
      }
    } catch {
      // Fallback to list entry when meta fetch fails
    } finally {
      detailLoading.value = false;
    }
  }

  async function upload(payload: {
    filename: string;
    base64: string;
    name?: string;
    kind?: string;
    category?: string;
    notes?: string;
    voiceAllowed?: boolean;
    registerForReview?: boolean;
  }) {
    const saved = await uploadResource(payload);
    items.value = [saved, ...items.value];
    return saved;
  }

  async function saveMeta(
    id: string,
    payload: {
      name?: string;
      notes?: string;
      archived?: boolean;
      voiceAllowed?: boolean;
      kind?: string;
      category?: string;
      tags?: string[];
      reviewStatus?: string;
    },
  ) {
    const saved = await updateResource(id, payload);
    const idx = items.value.findIndex((x) => x.id === id);
    if (idx >= 0) {
      items.value[idx] = { ...items.value[idx], ...saved };
    }
    if (selectedDetail.value?.id === id) {
      selectedDetail.value = { ...selectedDetail.value, ...saved };
    }
    await load(true);
    return saved;
  }

  async function markForReview(
    id: string,
    payload: { reviewStatus?: string; category?: string; notes?: string; name?: string } = {},
  ) {
    const saved = await registerResource(id, payload);
    const idx = items.value.findIndex((x) => x.id === id);
    if (idx >= 0) {
      items.value[idx] = { ...items.value[idx], ...saved };
    }
    if (selectedDetail.value?.id === id) {
      selectedDetail.value = { ...selectedDetail.value, ...saved };
    }
    await load(true);
    return saved;
  }

  async function remove(id: string, options: { soft?: boolean } = {}) {
    const res = await deleteResource(id, options);
    if (res.softDeleted || res.archived) {
      const idx = items.value.findIndex((x) => x.id === id);
      if (idx >= 0) {
        items.value[idx] = {
          ...items.value[idx],
          archived: true,
          availability: {
            ...(items.value[idx].availability ?? {}),
            state: 'archived',
            canUseInProduction: false,
          },
        };
      }
      if (selectedDetail.value?.id === id) {
        selectedDetail.value = { ...selectedDetail.value, archived: true };
      }
    } else {
      items.value = items.value.filter((x) => x.id !== id);
      if (selectedDetail.value?.id === id) {
        selectedDetail.value = null;
      }
    }
    return res;
  }

  async function restore(id: string) {
    return await saveMeta(id, { archived: false });
  }

  async function batchRemove(targets: Array<{ id: string; soft: boolean }>) {
    let hardDeleted = 0;
    let softArchived = 0;
    const failed: Array<{ id: string; error: string }> = [];
    for (const target of targets) {
      try {
        const res = await remove(target.id, { soft: target.soft });
        if (res.softDeleted || res.archived) softArchived += 1;
        else hardDeleted += 1;
      } catch (err: unknown) {
        failed.push({ id: target.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { hardDeleted, softArchived, failed };
  }

  async function batchRestore(ids: string[]) {
    let restored = 0;
    const failed: Array<{ id: string; error: string }> = [];
    for (const id of ids) {
      try {
        await updateResource(id, { archived: false });
        restored += 1;
      } catch (err: unknown) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    await load(true);
    return { restored, failed };
  }

  return {
    items,
    loading,
    error,
    selectedDetail,
    detailLoading,
    load,
    loadDetail,
    upload,
    saveMeta,
    markForReview,
    remove,
    restore,
    batchRemove,
    batchRestore,
  };
});
