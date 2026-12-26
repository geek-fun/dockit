<template>
  <div class="connection-list-container">
    <!-- Global Toolbar -->
    <div class="connection-toolbar">
      <div class="toolbar-left">
        <span class="connections-title">{{ $t('connection.savedConnections') }}</span>
        <span class="connections-count">{{ totalItems }}</span>
      </div>
      <div v-if="totalItems > 0 || listFilter" class="toolbar-right">
        <div class="filter-input-wrapper">
          <SearchInput
            v-model="listFilter"
            :placeholder="$t('connection.filterPlaceholder')"
            class="w-full"
            input-class="pr-8"
          />
          <button v-if="listFilter" class="filter-clear-btn" @click="listFilter = ''">
            <span class="i-carbon-close h-3.5 w-3.5" />
          </button>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="outline" size="sm" class="sort-trigger">
              <span :class="sortDirIcon" class="h-4 w-4" />
              {{ $t(`connection.sortBy.${listSortKey}`) }}
              <span class="i-carbon-chevron-down h-3 w-3 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="sort-dropdown-content">
            <div class="sort-section-label">{{ $t('connection.sortBy.sortBy') }}</div>
            <DropdownMenuItem
              v-for="option in sortOptions"
              :key="option.key"
              class="sort-menu-item"
              @click="handleSortSelect(option.key)"
            >
              <span class="sort-item-label">{{ option.label }}</span>
              <span
                v-if="listSortKey === option.key"
                :class="sortDirIcon"
                class="h-3.5 w-3.5 ml-auto text-primary"
              />
            </DropdownMenuItem>
            <div class="sort-divider" />
            <div class="sort-section-label">{{ $t('connection.sortBy.direction') }}</div>
            <DropdownMenuItem class="sort-menu-item" @click="toggleSortDir">
              <span class="sort-item-label">
                {{ $t(`connection.sortBy.${listSortDir === 'asc' ? 'ascending' : 'descending'}`) }}
              </span>
              <span :class="sortDirIcon" class="h-3.5 w-3.5 ml-auto text-primary" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <FloatingMenu @select="handleFabAction" />
    </div>

    <div class="connection-scroll-container">
      <!-- Unified grid: profiles first, then all connections -->
      <div class="connection-list-body">
        <!-- SSH Profile cards -->
        <div
          v-for="profile in filteredProfiles"
          :key="'ssh-' + profile.id"
          class="connection-card profile-card ui-pressable"
          @click="manageSshProfile(profile)"
        >
          <div class="card-top">
            <div class="card-icon-wrapper profile-icon">
              <Key class="h-4 w-4" />
            </div>
            <div class="ssh-badge-icon" title="SSH Profile">
              <span class="i-carbon-locked h-3.5 w-3.5 text-green-500" />
            </div>
          </div>
          <div class="card-info">
            <div class="card-name">{{ profile.name }}</div>
            <div class="card-detail">
              {{ profile.username }}@{{ profile.host }}:{{ profile.port }}
            </div>
          </div>
          <div class="card-badges">
            <Badge variant="outline" class="card-badge type-badge profile-type-badge">
              <span class="i-carbon-key h-3 w-3 mr-0.5" />
              SSH
            </Badge>
            <Badge variant="secondary" class="card-badge">
              {{ profile.authMethod || 'password' }}
            </Badge>
          </div>
          <div class="card-actions" @click.stop="">
            <TooltipProvider :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="h-7 w-7"
                    :aria-label="`${$t('connection.operations.edit')}: ${profile.name}`"
                    @click="manageSshProfile(profile)"
                  >
                    <Pencil class="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {{ $t('connection.operations.edit') }}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <TooltipProvider :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="h-7 w-7 text-destructive"
                    :aria-label="`${$t('connection.operations.remove')}: ${profile.name}`"
                    @click="removeSshProfile(profile.id)"
                  >
                    <Trash2 class="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {{ $t('connection.operations.remove') }}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>

        <!-- Connection cards -->
        <div
          v-for="connection in filteredConnections"
          :key="'conn-' + connection.id"
          :data-connection-id="connection.id"
          tabindex="-1"
          class="connection-card ui-pressable"
          @click="handleSelect('connect', connection)"
        >
          <div class="card-top">
            <div class="card-icon-wrapper">
              <component :is="getDbIcon(connection.type)" class="h-4 w-4" />
            </div>
            <div v-if="hasSsh(connection)" class="ssh-badge-icon" title="SSH Tunnel">
              <span class="i-carbon-locked h-3.5 w-3.5 text-green-500" />
            </div>
          </div>
          <div class="card-info">
            <div class="card-name">{{ connection.name }}</div>
            <div class="card-detail">{{ getConnectionDetail(connection) }}</div>
          </div>
          <div class="card-badges">
            <Badge variant="outline" class="card-badge type-badge">
              {{ getDatabaseLabel(connection.type) }}
            </Badge>
            <Badge
              v-if="hasSsh(connection)"
              variant="secondary"
              class="card-badge ssh-tunnel-badge"
            >
              <span class="i-carbon-locked h-3 w-3 mr-0.5" />
              SSH
              <ProBadge v-if="!entitlementStore.isLocalUltimate" size="xs" class="ml-1" />
            </Badge>
            <Badge v-if="getVersion(connection)" variant="secondary" class="card-badge">
              {{ getVersion(connection) }}
            </Badge>
            <Badge
              v-if="connection.type === DatabaseType.DYNAMODB"
              variant="secondary"
              class="card-badge"
            >
              {{ getConnectionTarget(connection) }}
            </Badge>
            <Badge
              v-if="connection.type === DatabaseType.MONGODB"
              variant="secondary"
              class="card-badge"
            >
              {{ getMongoAuthLabel(connection) }}
            </Badge>
            <TooltipProvider v-if="getMongoAuthType(connection)" :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span
                    :class="[
                      getMongoAuthType(connection)!.icon,
                      getMongoAuthType(connection)!.color,
                    ]"
                    class="h-3.5 w-3.5 cursor-default"
                  />
                </TooltipTrigger>
                <TooltipContent side="top">
                  {{ getMongoAuthType(connection)!.label }}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <TooltipProvider v-if="getMongoTls(connection)" :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span class="i-carbon-locked text-green-500 h-3.5 w-3.5 cursor-default" />
                </TooltipTrigger>
                <TooltipContent side="top">TLS Enabled</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <TooltipProvider v-if="getEsProtocol(connection)" :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span
                    :class="[getEsProtocol(connection)!.icon, getEsProtocol(connection)!.color]"
                    class="h-3.5 w-3.5 cursor-default"
                  />
                </TooltipTrigger>
                <TooltipContent side="top">{{ getEsProtocol(connection)!.label }}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <TooltipProvider v-if="getEsAuthType(connection)" :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span
                    :class="[getEsAuthType(connection)!.icon, getEsAuthType(connection)!.color]"
                    class="h-3.5 w-3.5 cursor-default"
                  />
                </TooltipTrigger>
                <TooltipContent side="top">{{ getEsAuthType(connection)!.label }}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          <div class="card-actions" @click.stop="">
            <TooltipProvider :delay-duration="200">
              <Tooltip>
                <TooltipTrigger as-child>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="h-7 w-7"
                    :aria-label="`${$t('connection.operations.connect')}: ${connection.name}`"
                    @click="handleSelect('connect', connection)"
                  >
                    <span class="i-carbon-login h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {{ $t('connection.operations.connect') }}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  :aria-label="`${$t('dialogOps.moreActions')}: ${connection.name}`"
                >
                  <span class="i-carbon-overflow-menu-horizontal h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem @click="handleSelect('edit', connection)">
                  <span class="i-carbon-edit h-4 w-4 mr-2" />
                  {{ $t('connection.operations.edit') }}
                </DropdownMenuItem>
                <DropdownMenuItem @click="handleSelect('clone', connection)">
                  <span class="i-carbon-copy h-4 w-4 mr-2" />
                  {{ $t('connection.operations.clone') }}
                </DropdownMenuItem>
                <DropdownMenuItem
                  class="text-destructive"
                  @click="handleSelect('remove', connection)"
                >
                  <span class="i-carbon-trash-can h-4 w-4 mr-2" />
                  {{ $t('connection.operations.remove') }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div
        v-if="filteredProfiles.length === 0 && filteredConnections.length === 0"
        class="filter-empty-state"
      >
        <span
          :class="listFilter ? 'i-carbon-search' : 'i-carbon-data-base'"
          class="h-8 w-8 text-muted-foreground"
        />
        <p class="text-sm text-muted-foreground">
          {{
            $t(
              listFilter
                ? 'connection.noMatchingConnections'
                : 'connection.emptyState.noConnections',
            )
          }}
        </p>
      </div>
    </div>
  </div>

  <EsConnectDialog ref="esConnectDialog" @saved="revealSaved" />
  <DynamodbConnectDialog ref="dynamodbConnectDialog" @saved="revealSaved" />
  <MongodbConnectDialog ref="mongodbConnectDialog" @saved="revealSaved" />
  <ConnectingModal ref="connectingModal" />
  <SshProfileDialog ref="sshProfileDialogRef" />
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onDeactivated, onBeforeUnmount, nextTick } from 'vue';
import { cloneDeep } from 'lodash';
import { invoke } from '@tauri-apps/api/core';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';

import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useDialogService, useMessageService } from '@/composables';
import { storeToRefs } from 'pinia';
import { getDbIcon } from '@/components/workspace';
import { connectionSort } from '@/common/workspace';
import { CustomError, MIN_LOADING_TIME } from '../../../common';
import { useLang } from '../../../lang';
import {
  Connection,
  ConnectionSortKey,
  DatabaseType,
  DynamoDBConnection,
  MongoDBConnection,
  SearchConnection,
  SshConnectionConfig,
  isSearchConnection,
  useConnectionStore,
  useSshProfileStore,
  useEntitlementStore,
  SshProfile,
} from '../../../store';
import { openUpgradeDialog, ProBadge } from '@/components/upgrade';
import FloatingMenu, { type FloatingMenuAction } from './floating-menu.vue';
import EsConnectDialog from './es-connect-dialog.vue';
import DynamodbConnectDialog from './dynamodb-connect-dialog.vue';
import MongodbConnectDialog from './mongodb-connect-dialog.vue';
import ConnectingModal from './connecting-modal.vue';
import SshProfileDialog from './ssh-profile-dialog.vue';
import { Key, Pencil, Trash2 } from '@lucide/vue';

const emits = defineEmits(['tab-panel']);

const dialog = useDialogService();
const message = useMessageService();
const lang = useLang();

const connectionStore = useConnectionStore();
const { fetchConnections, removeConnection, freshConnection } = connectionStore;
const { connections, listFilter, listSortKey, listSortDir } = storeToRefs(connectionStore);
fetchConnections();

const sshStore = useSshProfileStore();
const entitlementStore = useEntitlementStore();
const sshProfileDialogRef = ref<InstanceType<typeof SshProfileDialog> | null>(null);

const openNewSshProfile = () => {
  sshProfileDialogRef.value?.show(null);
};

// SSH profile management is Ultimate-only — the modal (pricing + trial)
// is kept for these entry points; the website jump is for usage strips
const guardSshProfileManagement = (): boolean => {
  if (entitlementStore.isLocalUltimate) return true;
  openUpgradeDialog('ssh_tunnel');
  return false;
};

const manageSshProfile = (profile: SshProfile) => {
  if (!guardSshProfileManagement()) return;
  editSshProfile(profile);
};

const removeSshProfile = (profileId: string) => {
  if (!guardSshProfileManagement()) return;
  deleteSshProfile(profileId);
};

const editSshProfile = (profile: SshProfile) => {
  sshProfileDialogRef.value?.show(profile);
};

const deleteSshProfile = async (profileId: string) => {
  const profile = sshStore.profiles.find(p => p.id === profileId);
  if (!profile) return;

  // Check if any connection references this SSH profile
  const referringConnections = connections.value.filter(c =>
    c.sshTunnel?.profileIds?.includes(profileId),
  );
  let warningContent = `Delete SSH profile "${profile.name}" permanently?`;
  if (referringConnections.length > 0) {
    const names = referringConnections.map(c => `"${c.name}"`).join(', ');
    warningContent += `\n\nThis profile is used by ${referringConnections.length} connection(s): ${names}. Those connections will lose SSH tunnel access.`;
  }

  dialog.warning({
    title: lang.t('dialogOps.warning'),
    content: warningContent,
    positiveText: lang.t('dialogOps.confirm'),
    negativeText: lang.t('dialogOps.cancel'),
    onPositiveClick: async () => {
      try {
        // Detach this profile from all connections that reference it
        for (const c of referringConnections) {
          if (c.sshTunnel?.profileIds) {
            c.sshTunnel.profileIds = c.sshTunnel.profileIds.filter(id => id !== profileId);
            await connectionStore.saveConnection(c);
          }
        }
        await sshStore.deleteProfile(profileId);
        message.success(`SSH profile "${profile.name}" deleted`);
      } catch (_error) {
        message.error('Failed to delete SSH profile');
      }
    },
  });
};

onMounted(async () => {
  await sshStore.fetchProfiles();
});

const sortDirIcon = computed(() =>
  listSortDir.value === 'asc' ? 'i-carbon-arrow-up' : 'i-carbon-arrow-down',
);

const sortOptions = computed(() => [
  { key: 'name' as ConnectionSortKey, label: lang.t('connection.sortBy.name') },
  { key: 'type' as ConnectionSortKey, label: lang.t('connection.sortBy.type') },
  { key: 'dateCreated' as ConnectionSortKey, label: lang.t('connection.sortBy.dateCreated') },
]);

const handleSortSelect = (key: ConnectionSortKey) => {
  if (listSortKey.value === key) {
    listSortDir.value = listSortDir.value === 'asc' ? 'desc' : 'asc';
  } else {
    listSortKey.value = key;
    listSortDir.value = 'asc';
  }
};

const toggleSortDir = () => {
  listSortDir.value = listSortDir.value === 'asc' ? 'desc' : 'asc';
};

const hasSsh = (c: Connection): boolean =>
  'sshTunnel' in c && c.sshTunnel != null && c.sshTunnel.enabled === true;

const filteredConnections = computed(() => {
  const keyword = listFilter.value.toLowerCase().trim();
  const dir = listSortDir.value === 'asc' ? 1 : -1;

  const filtered = keyword
    ? connections.value.filter(c => c.name.toLowerCase().includes(keyword))
    : connections.value;

  return [...filtered].sort((a, b) => connectionSort[listSortKey.value](a, b) * dir);
});

const filteredProfiles = computed(() => {
  const keyword = listFilter.value.toLowerCase().trim();
  if (!keyword) return sshStore.profiles;
  return sshStore.profiles.filter(p => p.name.toLowerCase().includes(keyword));
});

const totalItems = computed(() => filteredProfiles.value.length + filteredConnections.value.length);

let activeConnectionAttempt: symbol | undefined;
const connectingModal = ref<InstanceType<typeof ConnectingModal> | null>(null);

onDeactivated(() => {
  activeConnectionAttempt = undefined;
  connectingModal.value?.hide();
});

const getDatabaseLabel = (type: DatabaseType) => {
  switch (type) {
    case DatabaseType.ELASTICSEARCH:
      return 'Elasticsearch';
    case DatabaseType.OPENSEARCH:
      return 'OpenSearch';
    case DatabaseType.EASYSEARCH:
      return 'EasySearch';
    case DatabaseType.DYNAMODB:
      return 'DynamoDB';
    case DatabaseType.MONGODB:
      return 'MongoDB';
    default:
      return 'Unknown';
  }
};

const getConnectionDetail = (connection: Connection) => {
  if (isSearchConnection(connection)) {
    const es = connection as SearchConnection;
    const url = `${es.host}:${es.port}`;
    return url.length > 30 ? url.substring(0, 30) + '...' : url;
  }
  if (connection.type === DatabaseType.MONGODB) {
    const mongo = connection as MongoDBConnection;
    if (mongo.auth.kind === 'uri') {
      const uri = mongo.auth.uri;
      return uri.length > 30 ? uri.substring(0, 30) + '...' : uri;
    }
    const host = `${mongo.host}:${mongo.port}`;
    return host.length > 30 ? host.substring(0, 30) + '...' : host;
  }
  const dynamo = connection as DynamoDBConnection;
  const tableCount = dynamo.tables?.length ?? 0;
  const tableSummary = `${tableCount} table${tableCount === 1 ? '' : 's'}`;
  return dynamo.region ? `${dynamo.region} / ${tableSummary}` : tableSummary;
};

const getVersion = (connection: Connection) => {
  if (isSearchConnection(connection)) {
    const es = connection as SearchConnection;
    return es.version ? `v${es.version}` : '';
  }
  return '';
};

const getConnectionTarget = (connection: Connection) => {
  const dynamo = connection as DynamoDBConnection;
  return dynamo.endpointUrl ? lang.t('connection.localTarget') : lang.t('connection.cloudTarget');
};

const getEsProtocol = (
  connection: Connection,
): { label: string; icon: string; color: string } | null => {
  if (!isSearchConnection(connection)) return null;
  const es = connection as SearchConnection;
  const isHttps = es.host?.toLowerCase().startsWith('https://');
  return isHttps
    ? { label: 'HTTPS', icon: 'i-carbon-locked', color: 'text-green-500' }
    : { label: 'HTTP', icon: 'i-carbon-unlocked', color: 'text-yellow-500' };
};

const getEsAuthType = (
  connection: Connection,
): { label: string; icon: string; color: string } | null => {
  if (!isSearchConnection(connection)) return null;
  const es = connection as SearchConnection;
  if (es.authType === 'aws')
    return { label: 'AWS IAM · ' + es.awsService, icon: 'i-carbon-locked', color: 'text-blue-500' };
  if (es.authType === 'basic')
    return {
      label: lang.t('connection.authTypeBasic'),
      icon: 'i-carbon-password',
      color: 'text-blue-500',
    };
  if (es.authType === 'apiKey')
    return {
      label: lang.t('connection.authTypeApiKey'),
      icon: 'i-carbon-api',
      color: 'text-blue-500',
    };
  return {
    label: lang.t('connection.authTypeNone'),
    icon: 'i-carbon-subtract',
    color: 'text-muted-foreground',
  };
};

const getMongoAuthLabel = (connection: Connection): string => {
  if (connection.type !== DatabaseType.MONGODB) return '';
  const mongo = connection as MongoDBConnection;
  if (mongo.auth.kind === 'scram') return lang.t('connection.mongodb.authLabelScram');
  if (mongo.auth.kind === 'uri') return lang.t('connection.mongodb.authLabelUri');
  return lang.t('connection.mongodb.authLabelNone');
};

const getMongoAuthType = (
  connection: Connection,
): { label: string; icon: string; color: string } | null => {
  if (connection.type !== DatabaseType.MONGODB) return null;
  const mongo = connection as MongoDBConnection;
  if (mongo.auth.kind === 'scram')
    return {
      label: lang.t('connection.mongodb.authTypeScram'),
      icon: 'i-carbon-password',
      color: 'text-blue-500',
    };
  if (mongo.auth.kind === 'uri')
    return {
      label: lang.t('connection.mongodb.authTypeUri'),
      icon: 'i-carbon-link',
      color: 'text-purple-500',
    };
  return {
    label: lang.t('connection.mongodb.authTypeNone'),
    icon: 'i-carbon-subtract',
    color: 'text-muted-foreground',
  };
};

const getMongoTls = (connection: Connection): boolean => {
  if (connection.type !== DatabaseType.MONGODB) return false;
  const mongo = connection as MongoDBConnection;
  return mongo.tls === true;
};

const handleSelect = (key: string, connection: Connection) => {
  switch (key) {
    case 'connect':
      establishConnect(connection);
      break;
    case 'edit':
      editConnect(connection);
      break;
    case 'clone':
      cloneConnect(connection);
      break;
    case 'remove':
      removeConnect(connection);
      break;
  }
};

const revealSaved = async (id: string | number) => {
  if (!filteredConnections.value.some(c => c.id === id)) listFilter.value = '';
  await nextTick();
  const card = document.querySelector<HTMLElement>(
    '[data-connection-id="' + CSS.escape(String(id)) + '"]',
  );
  card?.scrollIntoView({ block: 'nearest' });
  card?.focus({ preventScroll: true });
};
onBeforeUnmount(() => {
  activeConnectionAttempt = undefined;
});
const establishConnect = async (connection: Connection) => {
  if (!connectingModal.value) return;
  const attempt = Symbol();
  activeConnectionAttempt = attempt;
  const isCurrent = () => activeConnectionAttempt === attempt;

  const sshTunnelSkipped = hasSsh(connection) && !entitlementStore.isLocalUltimate;
  connectingModal.value.show(
    connection.name,
    () => {
      if (isCurrent()) activeConnectionAttempt = undefined;
    },
    () => establishConnect(connection),
    sshTunnelSkipped ? lang.t('connection.ssh.tunnelSkipped') : null,
  );
  const startTime = Date.now();

  // When the tunnel is set to use the system proxy, warn if none is
  // currently detected — the backend silently falls back to a direct
  // connection, so the user should know traffic is not proxied.
  let proxyWarning: string | null = null;
  const sshTunnel = (connection as { sshTunnel?: SshConnectionConfig }).sshTunnel;
  if (sshTunnel?.enabled && sshTunnel.useSystemProxy) {
    try {
      // Probe against the FIRST HOP (the bastion), not the database host:
      // the backend resolves the system proxy against the first SSH hop's
      // host/port, so a bastion in NO_PROXY / the OS exception list is what
      // determines whether traffic actually bypasses the proxy.
      const firstHop = sshTunnel.inline
        ? { host: sshTunnel.inline.host, port: sshTunnel.inline.port }
        : sshTunnel.profileIds?.length
          ? (() => {
              const p = sshStore.getProfileById(sshTunnel.profileIds![0]);
              return p ? { host: p.host, port: p.port } : null;
            })()
          : null;
      const detected =
        firstHop?.host && firstHop.port
          ? await invoke<string | null>('detect_system_proxy', {
              host: firstHop.host,
              port: firstHop.port,
            })
          : await invoke<string | null>('detect_system_proxy');
      if (!detected) {
        proxyWarning = lang.t('connection.ssh.systemProxyNotDetected');
      }
    } catch {
      proxyWarning = null;
    }
  }

  if (!isCurrent()) return;
  if (proxyWarning) connectingModal.value?.setWarning(proxyWarning);

  try {
    const newConnection = await freshConnection(connection);

    if (!isCurrent()) {
      return;
    }

    if (isSearchConnection(newConnection) && newConnection.version) {
      try {
        const existing = connectionStore.connections.find(c => c.id === newConnection.id);
        if (existing && isSearchConnection(existing)) {
          Object.assign(existing, {
            version: newConnection.version,
            type: newConnection.type,
            clusterName: newConnection.clusterName,
            clusterUuid: newConnection.clusterUuid,
          });
          connectionStore.saveConnection(existing);
        }
      } catch {
        // silently skip — connection already succeeded, version persistence is best-effort
      }
    }

    // Ensure minimum 1.5 seconds loading time
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    if (!isCurrent()) {
      return;
    }

    connectingModal.value?.hide();
    activeConnectionAttempt = undefined;
    emits('tab-panel', { action: 'ADD_PANEL', connection: newConnection });
  } catch (err) {
    if (!isCurrent()) {
      return;
    }

    // Ensure minimum 1.5 seconds loading time before showing error
    const elapsed = Date.now() - startTime;
    const remainingTime = Math.max(0, MIN_LOADING_TIME - elapsed);
    if (remainingTime > 0) {
      await new Promise(resolve => setTimeout(resolve, remainingTime));
    }

    if (!isCurrent()) {
      return;
    }

    // Show error in modal
    let errorMessage: string;
    if (err instanceof CustomError) {
      errorMessage = `status: ${err.status}, details: ${err.details}`;
    } else if (err instanceof Error) {
      errorMessage = err.message;
    } else {
      errorMessage = String(err);
    }

    connectingModal.value?.showError(
      errorMessage,
      sshTunnelSkipped ? lang.t('connection.ssh.tunnelSkippedHint') : undefined,
    );
  }
};

// edit connect info
const editConnect = (connection: Connection) => {
  if (!connection.type) {
    console.error('Connection type is missing'); // eslint-disable-line no-console
    return;
  }
  if (isSearchConnection(connection)) {
    esConnectDialog.value.showMedal(connection);
  } else if (connection.type === DatabaseType.DYNAMODB) {
    dynamodbConnectDialog.value.showMedal(connection);
  } else if (connection.type === DatabaseType.MONGODB) {
    mongodbConnectDialog.value.showMedal(connection);
  }
};

// clone connection
const cloneConnect = (connection: Connection) => {
  if (!connection.type) {
    console.error('Connection type is missing'); // eslint-disable-line no-console
    return;
  }

  const clonedConnection = cloneDeep(connection);
  clonedConnection.id = undefined;
  clonedConnection.name = `${connection.name} (copy)`;

  if (isSearchConnection(connection)) {
    const esClone = clonedConnection as SearchConnection;
    esClone.indices = [];
    esClone.activeIndex = undefined;
    esClone.version = '';
    esClone.clusterName = '';
    esClone.clusterUuid = '';
    esConnectDialog.value.showMedal(esClone);
  } else if (connection.type === DatabaseType.DYNAMODB) {
    const dynamoClone = clonedConnection as DynamoDBConnection;
    dynamoClone.tables = undefined;
    dynamodbConnectDialog.value.showMedal(dynamoClone);
  } else if (connection.type === DatabaseType.MONGODB) {
    const mongoClone = clonedConnection as MongoDBConnection;
    mongoClone.collections = undefined;
    mongodbConnectDialog.value.showMedal(mongoClone);
  }
};

const removeConnect = (connection: Connection) => {
  dialog.warning({
    title: lang.t('dialogOps.warning'),
    content: lang.t('dialogOps.removeNotice'),
    positiveText: lang.t('dialogOps.confirm'),
    negativeText: lang.t('dialogOps.cancel'),
    onPositiveClick: async () => {
      try {
        await removeConnection(connection);
        message.success(lang.t('dialogOps.removeSuccess'));
      } catch (_error) {
        message.error(lang.t('connection.unknownError'));
      }
    },
  });
};

const esConnectDialog = ref();
const dynamodbConnectDialog = ref();
const mongodbConnectDialog = ref();

const handleFabAction = (action: FloatingMenuAction) => {
  if (action === 'sshProfile') {
    if (!entitlementStore.isLocalUltimate) {
      openUpgradeDialog('ssh_tunnel');
      return;
    }
    openNewSshProfile();
    return;
  }
  if (
    action === DatabaseType.ELASTICSEARCH ||
    action === DatabaseType.OPENSEARCH ||
    action === DatabaseType.EASYSEARCH
  ) {
    esConnectDialog.value.showMedal(null, action);
  } else if (action === DatabaseType.DYNAMODB) {
    dynamodbConnectDialog.value.showMedal(null);
  } else if (action === DatabaseType.MONGODB) {
    mongodbConnectDialog.value.showMedal(null);
  }
};
</script>

<style scoped>
.connection-list-container {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.connection-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid hsl(var(--border));
}

.toolbar-left {
  margin-right: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.connections-title {
  font-size: var(--font-size-body);
  font-weight: 600;
  color: hsl(var(--foreground));
  white-space: nowrap;
}

.connections-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 10px;
  font-size: var(--font-size-dense);
  font-weight: 600;
  background: hsl(var(--muted));
  color: hsl(var(--muted-foreground));
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.filter-input-wrapper {
  position: relative;
  flex: 1;
  max-width: 320px;
}

.filter-clear-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  background: none;
  border: none;
  cursor: pointer;
  color: hsl(var(--muted-foreground));
  padding: 2px;
  display: flex;
  align-items: center;
  border-radius: 4px;
  transition:
    color 150ms ease-out,
    background-color 150ms ease-out;
}

.filter-clear-btn:hover {
  color: hsl(var(--foreground));
  background: hsl(var(--muted));
}

.filter-clear-btn:active {
  background: hsl(var(--accent));
}

.sort-trigger {
  gap: 6px;
  white-space: nowrap;
}

.sort-dropdown-content {
  min-width: 180px;
}

.sort-section-label {
  padding: 6px 8px 4px;
  font-size: var(--font-size-dense);
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: hsl(var(--muted-foreground));
}

.sort-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sort-item-label {
  flex: 1;
}

.sort-divider {
  height: 1px;
  background: hsl(var(--border));
  margin: 4px 8px;
}

.filter-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
}

.connection-scroll-container {
  flex: 1;
  height: 0;
  overflow: auto;
}

.connection-list-body {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;
  padding: 16px;
}

.ssh-badge-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: hsl(var(--primary) / 0.08);
}

.ssh-tunnel-badge {
  color: hsl(142 76% 36%);
  border-color: hsl(142 76% 36% / 0.3);
  background: hsl(142 76% 36% / 0.06);
}

.profile-card {
  background: hsl(var(--primary) / 0.02);
}

.profile-icon {
  background: hsl(var(--primary) / 0.08);
  color: hsl(var(--primary));
}

.profile-type-badge {
  color: hsl(var(--primary));
  border-color: hsl(var(--primary) / 0.3);
  background: hsl(var(--primary) / 0.06);
}

.connection-card {
  min-width: 0;
  min-height: 140px;
  display: flex;
  flex-direction: column;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid hsl(var(--border));
  background: hsl(var(--card));
  cursor: pointer;
  transition:
    box-shadow 0.2s ease,
    border-color 0.2s ease;
}

.connection-card:hover {
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
  border-color: hsl(var(--primary) / 0.3);
}

.card-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 10px;
}

.card-icon-wrapper {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  background: hsl(var(--muted));
  display: flex;
  align-items: center;
  justify-content: center;
}

.card-info {
  min-height: 0;
  margin-bottom: 10px;
}

.card-name {
  font-size: var(--font-size-body);
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: hsl(var(--foreground));
  margin-bottom: 4px;
}

.card-detail {
  font-size: var(--font-size-dense);
  color: hsl(var(--muted-foreground));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-bottom: auto;
  align-content: flex-start;
}

.card-badge {
  font-size: var(--font-size-caption);
  padding: 1px 6px;
  font-weight: 500;
}

.type-badge {
  color: hsl(var(--primary));
  border-color: hsl(var(--primary) / 0.3);
  background: hsl(var(--primary) / 0.06);
}

.card-actions {
  display: flex;
  justify-content: flex-end;
  gap: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .connection-card,
  .filter-clear-btn {
    transition: none;
  }
}
</style>

<style scoped>
.connection-list-container {
  container-type: inline-size;
}
.toolbar-right {
  min-width: 0;
}
.filter-input-wrapper {
  min-width: 0;
}
@container (max-width:680px) {
  .toolbar-left {
    display: none;
  }
  .toolbar-right {
    flex: 1;
    margin-left: 0;
  }
  .connection-toolbar {
    padding-inline: 12px;
  }
}
@container (max-width:460px) {
  .connection-toolbar {
    flex-wrap: wrap;
  }
  .toolbar-right {
    flex-basis: 100%;
    order: 3;
  }
  .floating-menu-container {
    margin-left: auto;
  }
  .connection-list-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
