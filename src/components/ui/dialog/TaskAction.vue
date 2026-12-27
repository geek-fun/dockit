<script setup lang="ts">
import { inject } from 'vue';
import { taskHeader } from './taskPage';
const host = inject(taskHeader, undefined);
</script>
<template>
  <Teleport :disabled="!host" :to="host ? '#' + host + '-action' : 'body'"><slot /></Teleport>
</template>
