/**
 * The model list, kept between openings. The composer asks for it as the page
 * comes up, so the menu opens with the models already in it; opening it again
 * shows what is known at once and refreshes it behind.
 */
import { ref } from 'vue';
import { api } from '../../core/api.ts';

export type Model = { id: string, name?: string, description?: string };
type Catalog = { models: Model[], supported: boolean, closed: boolean };

export const catalog = ref<Catalog | null>(null);
let inflight: Promise<void> | null = null;

export function loadCatalog(): Promise<void> {
  inflight ??= api.get('/api/models')
    .then((out) => { catalog.value = { models: out.models || [], supported: out.supported, closed: Boolean(out.catalog) }; })
    // A failure is not kept: the menu says nothing is listed, and the next opening asks again.
    .catch(() => { catalog.value ??= { models: [], supported: false, closed: false }; })
    .finally(() => { inflight = null; });
  return inflight;
}
