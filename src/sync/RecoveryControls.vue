<script setup lang="ts">
import { ref, shallowRef, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readTextFile, stat, writeTextFile } from '@tauri-apps/plugin-fs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useUserStore } from '@/store/userStore';
import { recoveryCode } from './crypto';
import { restorable, unpack } from './archive';
import { useSyncSession } from './session';
import type { Catalog } from './enrollment';
import type { Entry, Workspace } from './engine';

const sync = useSyncSession();
const user = useUserStore();
const { t } = useI18n();
const l = (key: string) => t(`workspaceSync.${key}`);
const devices = shallowRef<Catalog>();
const request = ref('');
const secret = ref('');
const approvals = ref<Record<string, string>>({});
const next = ref('');
const source = ref('');
const fileCode = ref('');
const candidates = shallowRef<Entry[]>([]);
const selected = ref<string[]>([]);
const older = shallowRef<Entry[]>([]);
const mode = ref<'devices' | 'backups' | 'keys'>();
const confirmation = ref<{ label: string; work: () => void }>();
const ask = (label: string, work: () => void) => {
  confirmation.value = { label, work };
};
const confirm = () => {
  const run = confirmation.value?.work;
  confirmation.value = undefined;
  run?.();
};
const clear = () => {
  devices.value = undefined;
  request.value = '';
  secret.value = '';
  approvals.value = {};
  next.value = '';
  source.value = '';
  fileCode.value = '';
  candidates.value = [];
  older.value = [];
  selected.value = [];
  confirmation.value = undefined;
};
watch(
  () => sync.generation,
  () => {
    clear();
    mode.value = undefined;
  },
  { flush: 'sync' },
);
watch(() => !!sync.view, clear, { flush: 'sync' });
const refresh = async (client: Workspace) => {
  const version = sync.generation;
  const value = await client.catalog();
  if (version === sync.generation) {
    devices.value = value;
    approvals.value = {};
  }
};
const toggle = (value: typeof mode.value) => {
  clear();
  mode.value = value === mode.value ? undefined : value;
  if (mode.value === 'devices' || mode.value === 'backups') void sync.run(refresh);
};
const requestAccess = () =>
  sync.run(async client => {
    const version = sync.generation;
    const code = recoveryCode();
    await client.pairing(code, 'request');
    if (version === sync.generation) request.value = code;
  });
const action = (work: (client: Workspace) => Promise<unknown>) =>
  sync.run(async client => {
    await work(client);
    await refresh(client);
  });
const preview = (items: Entry[], owner: string, previous: Entry[] = []) => {
  candidates.value = items.filter(row => !!row.item);
  source.value = owner;
  selected.value = [];
  older.value = previous;
};
const previewSnapshot = (id: string) => {
  const version = sync.generation;
  void sync.run(async client => {
    const rows = await client.restore(id);
    if (version === sync.generation) preview(rows, user.userId);
  });
};
const swapVersion = (row: Entry) => {
  const current = candidates.value.find(r => r.id === row.id);
  const previous = older.value.filter(r => r.operation !== row.operation);
  preview(
    [row, ...candidates.value.filter(r => r.id !== row.id)],
    source.value,
    current ? [current, ...previous] : previous,
  );
};
const fileOperation = async <T,>(work: Promise<T>) =>
  work.catch(() => {
    throw Error('storage');
  });
const review = async () => {
  if (!fileCode.value.trim()) return;
  const version = sync.generation;
  await sync.run(async () => {
    const file = await fileOperation(open({ multiple: false, directory: false }));
    if (!file || version !== sync.generation) return;
    const info = await fileOperation(stat(file));
    if (version !== sync.generation) return;
    if (info.size > 128 * 1024 * 1024) throw Error('large');
    const data = await fileOperation(readTextFile(file));
    if (version !== sync.generation) return;
    const result = await unpack(data, fileCode.value.trim());
    if (version === sync.generation) {
      preview(result.items, result.owner, result.older);
      fileCode.value = '';
    }
  });
};
const exportData = (cloud: boolean) =>
  sync.run(async client => {
    const version = sync.generation;
    const text = await client.exportFile(cloud);
    const path = await fileOperation(
      save({
        defaultPath:
          'DocKit-' +
          new Date().toISOString().slice(0, 10) +
          '-' +
          crypto.randomUUID().slice(0, 8) +
          '.dockit-backup',
      }),
    );
    if (path && version === sync.generation) await fileOperation(writeTextFile(path, text));
  });
const chosen = computed(() =>
  restorable(candidates.value).filter(row => selected.value.includes(row.id)),
);
const missing = computed(() =>
  chosen.value.some(
    row =>
      row.item &&
      row.item.kind !== 'connection' &&
      row.item.connectionId &&
      !selected.value.includes(row.item.connectionId),
  ),
);
const restore = () => {
  const entries = chosen.value;
  void sync.change(async client => {
    await client.importCopies(entries);
    preview([], '');
  });
};
const rejoin = async () => {
  const code = secret.value.trim();
  if (!code) return;
  await sync.replaceKey(code, true);
  if (!sync.needsRejoin) secret.value = '';
};
const rotate = () =>
  void sync.replaceKey(next.value).then(() => {
    if (!sync.error) clear();
  });
</script>

<template>
  <div class="grid gap-2 min-w-0">
    <template v-if="!sync.view">
      <Button v-if="sync.remembered" variant="outline" @click="sync.unlock('', false, 'device')">
        {{ l('deviceUnlock') }}
      </Button>
      <Button v-if="sync.status?.space && !request" variant="outline" @click="requestAccess">
        {{ l('request') }}
      </Button>
      <template v-if="request">
        <p class="text-xs">{{ l('pairNote') }}</p>
        <code class="select-text break-all">{{ request }}</code>
        <Button @click="sync.unlock(request, false, 'claim')">{{ l('claim') }}</Button>
        <Button variant="outline" @click="request = ''">{{ t('common.cancel') }}</Button>
      </template>
    </template>
    <template v-else>
      <div class="flex gap-2 flex-wrap">
        <Button
          v-for="section in ['devices', 'keys', 'backups'] as const"
          :key="section"
          size="sm"
          variant="outline"
          :aria-expanded="mode === section"
          @click="toggle(section)"
        >
          {{ l(section) }}
        </Button>
      </div>
      <div v-if="mode" class="grid gap-2 rounded-md border p-3 min-w-0">
        <Button v-if="mode !== 'keys'" size="sm" variant="outline" @click="sync.run(refresh)">
          {{ l('refresh') }}
        </Button>
        <template v-if="mode === 'devices'">
          <p class="text-xs">{{ l('deviceNote') }}</p>
          <div v-for="d in devices?.devices" :key="d.id" class="grid gap-1 border-t pt-2">
            <strong class="break-all">
              {{ d.label }} · {{ d.id.slice(0, 8) }}
              {{ d.id === devices?.member ? '(' + t('accountSecurity.here') + ')' : '' }}
            </strong>
            <small>{{ new Date(d.seen).toLocaleString() }}</small>
            <template v-if="d.id !== devices?.member">
              <template v-if="d.challenge">
                <Input
                  v-model="approvals[d.id]"
                  type="password"
                  autocomplete="off"
                  :aria-label="l('pairNote')"
                  :placeholder="l('pairNote')"
                />
                <Button
                  :disabled="!approvals[d.id]?.trim()"
                  @click="action(c => c.approve(d, approvals[d.id].trim()))"
                >
                  {{ l('approve') }}
                </Button>
              </template>
              <Button
                variant="outline"
                @click="ask(l('revoke') + ' · ' + d.label, () => action(c => c.revoke(d.id)))"
              >
                {{ l('revoke') }}
              </Button>
            </template>
          </div>
        </template>
        <template v-if="mode === 'keys'">
          <p class="text-xs">{{ l('keyNote') }}</p>
          <Button variant="outline" @click="sync.remember(!sync.remembered)">
            {{ l(sync.remembered ? 'requireCode' : 'remember') }}
          </Button>
          <template v-if="sync.needsRejoin">
            <Input
              v-model="secret"
              type="password"
              autocomplete="off"
              :aria-label="l('key')"
              :placeholder="l('key')"
            />
            <Button :disabled="!secret.trim()" @click="rejoin">{{ l('rejoin') }}</Button>
          </template>
          <Button v-if="!next" variant="outline" @click="next = recoveryCode()">
            {{ l('rotate') }}
          </Button>
          <template v-else>
            <p class="text-xs">{{ l('warning') }}</p>
            <code class="select-text break-all">{{ next }}</code>
            <Button @click="ask(l('rotate'), rotate)">{{ l('enable') }}</Button>
            <Button
              variant="outline"
              @click="
                next = '';
                confirmation = undefined;
              "
            >
              {{ t('common.cancel') }}
            </Button>
          </template>
        </template>
        <template v-if="mode === 'backups'">
          <p class="text-xs">{{ l('backupNote') }}</p>
          <Button @click="action(c => c.backup())">{{ l('snapshot') }}</Button>
          <div
            v-for="backup in devices?.backups"
            :key="backup.id"
            class="flex flex-wrap gap-2 items-center"
          >
            <Button variant="outline" @click="previewSnapshot(backup.id)">
              {{ new Date(backup.createdAt).toLocaleString() }} · {{ backup.cursor }}
            </Button>
            <Button
              variant="ghost"
              @click="
                ask(t('common.delete') + ' · ' + backup.cursor, () =>
                  action(c => c.dropBackup(backup.id)),
                )
              "
            >
              {{ t('common.delete') }}
            </Button>
          </div>
          <Button variant="outline" @click="exportData(true)">{{ l('export') }}</Button>
          <Button variant="outline" @click="exportData(false)">{{ l('localExport') }}</Button>
          <Input
            v-model="fileCode"
            type="password"
            autocomplete="off"
            :aria-label="l('key')"
            :placeholder="l('key')"
          />
          <Button variant="outline" :disabled="!fileCode.trim()" @click="review">
            {{ l('file') }}
          </Button>
          <div v-if="source" class="grid gap-2">
            <p class="text-sm break-all">{{ source }} → {{ user.email || user.userId }}</p>
            <p class="text-xs">{{ l('copyNote') }}</p>
            <label
              v-for="row in candidates"
              :key="row.id"
              class="flex items-center gap-2 min-h-9 break-all"
            >
              <input v-model="selected" type="checkbox" :value="row.id" />
              {{ row.item?.name }} · {{ row.id.slice(0, 8) }}
            </label>
            <small v-if="missing" role="alert">{{ l('dependency') }}</small>
            <Button
              :disabled="!chosen.length || missing"
              @click="ask(l('copy') + ' · ' + chosen.length, restore)"
            >
              {{ l('copy') }}
            </Button>
            <details v-if="older.length">
              <summary>{{ l('history') }} · {{ older.length }}</summary>
              <div
                v-for="row in older"
                :key="row.operation"
                class="flex flex-wrap gap-1 items-center"
              >
                {{ row.item?.name }} {{ row.time }}
                <Button size="sm" variant="outline" @click="swapVersion(row)">
                  {{ l('reviewVersion') }}
                </Button>
              </div>
            </details>
          </div>
        </template>
        <div v-if="confirmation" class="grid gap-2" role="alert">
          <strong class="break-all">{{ confirmation.label }}</strong>
          <Button variant="destructive" @click="confirm">{{ t('common.confirm') }}</Button>
          <Button variant="outline" @click="confirmation = undefined">
            {{ t('common.cancel') }}
          </Button>
        </div>
      </div>
    </template>
  </div>
</template>
