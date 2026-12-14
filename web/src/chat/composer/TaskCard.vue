<script setup lang="ts">
/**
 * The chat's checklist, as the model keeps it. A list that is all done folds
 * to its heading; the server drops it once the next question is asked.
 */
import { computed } from 'vue';
import { useChat } from '../../stores/chat.ts';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

const chat = useChat();
const tasks = computed(() => chat.model.tasks || []);
const done = computed(() => tasks.value.filter((t) => t.status === 'completed').length);
const MARK: Record<string, string> = { completed: 'check', in_progress: 'doing' };
</script>

<template>
  <details v-if="tasks.length" id="chatTasks" class="task-card" :open="done < tasks.length">
    <summary class="task-heading"><strong>{{ t('Tasks') }}</strong><span>{{ done }}/{{ tasks.length }}</span></summary>
    <ol class="task-items">
      <li v-for="(task, i) in tasks" :key="task.id || i" class="task-item" :class="`task-${task.status}`">
        <Icon class="task-mark" :name="MARK[task.status] || 'todo'" size=".95rem" /><span>{{ task.title }}</span>
      </li>
    </ol>
  </details>
</template>
