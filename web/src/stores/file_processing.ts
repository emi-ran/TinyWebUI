import { defineStore } from 'pinia';
import { reactive } from 'vue';
import { api, type ApiError } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import type { FilePagesReply } from '../../../shared/api.ts';

type Job = { done: number, total: number, error: string, active: boolean };
export const useFileProcessing = defineStore('file-processing', () => {
  const jobs = reactive<Record<string, Job>>({});
  const controllers = new Map<string, AbortController>();
  async function start(id: string, maxPages: number, source?: Blob) {
    if (controllers.has(id) || jobs[id]?.error) return;
    const controller = new AbortController(); controllers.set(id, controller);
    jobs[id] = { done: 0, total: 0, error: '', active: true }; const job: Job = jobs[id];
    try {
      const { extractPdf } = await import('../core/pdf_processing.ts');
      await extractPdf(id, maxPages, controller.signal, (done, total) => { job.done = done; job.total = total; }, source);
      delete jobs[id];
    } catch (e) {
      if (controller.signal.aborted) delete jobs[id];
      else {
        // Another tab can finish after this tab read the page count.
        const completed = (e as ApiError).status === 409 && await api.get<FilePagesReply>(`/api/files/${encodeURIComponent(id)}/pages`).then(state => state.file.pageCount !== null, () => false);
        if (completed) delete jobs[id];
        else { job.error = e instanceof Error ? e.message : t('Could not read PDF.'); job.active = false; }
      }
    } finally { controllers.delete(id); }
  }
  function stop(id: string) { controllers.get(id)?.abort(); delete jobs[id]; }
  function retry(id: string, maxPages: number) { delete jobs[id]; void start(id, maxPages); }
  return { jobs, start, stop, retry };
});
