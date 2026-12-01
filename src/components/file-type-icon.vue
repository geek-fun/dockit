<template>
  <span
    class="file-type-icon"
    :class="`file-type-icon--${kind}`"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <svg
      v-if="kind === 'folder'"
      class="file-type-icon__svg"
      :width="size"
      :height="size"
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          :id="`${uid}-front`"
          x1="6"
          y1="14"
          x2="42"
          y2="42"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" class="stop-bg-start" />
          <stop offset="100%" class="stop-bg-end" />
        </linearGradient>
        <linearGradient
          :id="`${uid}-rim`"
          x1="6"
          y1="14"
          x2="42"
          y2="42"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" class="stop-folder-specular" />
          <stop offset="45%" class="stop-rim" />
          <stop offset="100%" class="stop-rim-fade" />
        </linearGradient>
        <linearGradient
          :id="`${uid}-sheen`"
          x1="0"
          y1="0"
          x2="48"
          y2="48"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="30%" class="stop-sheen-edge" />
          <stop offset="50%" class="stop-sheen-mid" />
          <stop offset="70%" class="stop-sheen-edge" />
        </linearGradient>
        <clipPath :id="`${uid}-clip`">
          <rect x="5" y="15" width="38" height="26" rx="5" />
        </clipPath>
      </defs>

      <path
        class="folder-back"
        d="M5 13C5 10.24 7.24 8 10 8H18.2C19.45 8 20.64 8.54 21.46 9.48L23.5 11.8H38C40.76 11.8 43 14.04 43 16.8V35C43 37.76 40.76 40 38 40H10C7.24 40 5 37.76 5 35V13Z"
        stroke-width="1"
      />
      <rect x="5" y="15" width="38" height="26" rx="5" :fill="`url(#${uid}-front)`" />
      <g :clip-path="`url(#${uid}-clip)`">
        <rect
          class="file-type-icon__sheen"
          x="-10"
          y="5"
          width="68"
          height="46"
          :fill="`url(#${uid}-sheen)`"
        />
      </g>
      <rect
        x="5.5"
        y="15.5"
        width="37"
        height="25"
        rx="4.5"
        :stroke="`url(#${uid}-rim)`"
        stroke-width="1"
      />
    </svg>

    <svg
      v-else
      class="file-type-icon__svg"
      :width="size"
      :height="size"
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          :id="`${uid}-bg`"
          x1="7"
          y1="3"
          x2="41"
          y2="45"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" class="stop-bg-start" />
          <stop offset="100%" class="stop-bg-end" />
        </linearGradient>
        <radialGradient :id="`${uid}-glow`" cx="50%" cy="62%" r="48%">
          <stop offset="0%" class="stop-glow-center" />
          <stop offset="100%" class="stop-glow-edge" />
        </radialGradient>
        <linearGradient
          :id="`${uid}-rim`"
          x1="7"
          y1="3"
          x2="41"
          y2="45"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" class="stop-specular-top" />
          <stop offset="40%" class="stop-rim" />
          <stop offset="100%" class="stop-rim-fade" />
        </linearGradient>
        <linearGradient
          :id="`${uid}-sheen`"
          x1="0"
          y1="0"
          x2="48"
          y2="48"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="32%" class="stop-sheen-edge" />
          <stop offset="50%" class="stop-sheen-mid" />
          <stop offset="68%" class="stop-sheen-edge" />
        </linearGradient>
        <clipPath :id="`${uid}-clip`">
          <path :d="DOC_PATH" />
        </clipPath>
      </defs>

      <path :d="DOC_PATH" :fill="`url(#${uid}-bg)`" />
      <g :clip-path="`url(#${uid}-clip)`">
        <rect
          class="file-type-icon__glow"
          x="7"
          y="3"
          width="34"
          height="42"
          :fill="`url(#${uid}-glow)`"
        />
        <path class="doc-top-strip" d="M7 3H29.5V5.5H7V3Z" />
        <path class="doc-fold-shadow" d="M29.5 14.5H41V17.5L30.5 14.5Z" />
        <rect
          class="file-type-icon__sheen"
          x="-10"
          y="-6"
          width="68"
          height="60"
          :fill="`url(#${uid}-sheen)`"
        />
      </g>
      <path :d="DOC_PATH" :stroke="`url(#${uid}-rim)`" stroke-width="1" />
      <path class="doc-fold" :d="FOLD_PATH" stroke-width="0.9" stroke-linejoin="round" />

      <!-- Generic / unknown file: Centered Emblem layout (no corner badge) -->
      <g v-if="kind === 'unknown'" class="unknown-lines" stroke-width="1.6" stroke-linecap="round">
        <line x1="16.5" y1="24" x2="30.5" y2="24" />
        <line x1="16.5" y1="28" x2="31.5" y2="28" />
        <line x1="16.5" y1="32" x2="26.5" y2="32" />
      </g>

      <!-- Supported DB files: subtle doc lines + floating Corner Badge -->
      <template v-else>
        <g class="doc-lines" stroke-width="1.6" stroke-linecap="round">
          <line x1="13" y1="15.5" x2="23" y2="15.5" />
          <line x1="13" y1="21.5" x2="31" y2="21.5" />
          <line x1="13" y1="27.5" x2="22" y2="27.5" />
          <line x1="13" y1="33.5" x2="19" y2="33.5" />
        </g>

        <rect class="corner-badge" x="23" y="24" width="21" height="21" rx="6" stroke-width="1" />

        <g v-if="kind === 'search'" transform="translate(26.5, 27.5) scale(0.583333)">
          <circle
            class="emblem-search-ring"
            cx="10.8"
            cy="10.8"
            r="6.2"
            stroke-width="2"
            fill-opacity="0.14"
          />
          <path
            class="emblem-search-handle"
            d="M15.4 15.4L20.2 20.2"
            stroke-width="2.2"
            stroke-linecap="round"
          />
          <circle class="emblem-search-dot" cx="10.8" cy="10.8" r="2.1" />
        </g>

        <g v-else-if="kind === 'partiql'" transform="translate(26.5, 27.5) scale(0.583333)">
          <ellipse
            class="emblem-partiql-cyl"
            cx="9.2"
            cy="6.4"
            rx="5.6"
            ry="2.2"
            stroke-width="1.6"
            fill="none"
          />
          <path
            class="emblem-partiql-cyl"
            d="M3.6 6.4V11.8C3.6 13 6.1 14 9.2 14"
            stroke-width="1.6"
            stroke-linecap="round"
            fill="none"
          />
          <path
            class="emblem-partiql-cyl"
            d="M3.6 11.8V17.2C3.6 18.4 6.1 19.4 9.2 19.4C10.4 19.4 11.6 19.2 12.5 18.9"
            stroke-width="1.6"
            stroke-linecap="round"
            fill="none"
          />
          <path
            class="emblem-partiql-bolt"
            d="M15.4 3.4L10.6 12.2H14.5L12.7 20.6L20.4 10.6H16.2L18.4 3.4H15.4Z"
            stroke-width="0.6"
            stroke-linejoin="round"
          />
        </g>

        <g v-else-if="kind === 'mongo'" transform="translate(26.5, 27.5) scale(0.583333)">
          <path
            class="emblem-mongo-leaf"
            d="M12.2 2.2C11.1 3.7 7.1 8.5 7.1 13.4C7.1 17.5 10.2 19.8 11.4 20.5L11.7 22.3H12.7L13 20.5C14.2 19.8 17.3 17.5 17.3 13.4C17.3 8.5 13.3 3.7 12.2 2.2Z"
          />
          <path
            class="emblem-mongo-vein"
            d="M12.2 9.4V19.6"
            stroke-width="1.25"
            stroke-linecap="round"
            opacity="0.85"
          />
        </g>
      </template>
    </svg>
  </span>
</template>

<script setup lang="ts">
import { useId } from 'vue';
import type { FileIconKind } from '@/common';

withDefaults(
  defineProps<{
    kind: FileIconKind;
    size?: number;
  }>(),
  {
    size: 48,
  },
);

const uid = useId();

const DOC_PATH =
  'M 12 3 H 29.5 L 41 14.5 V 40 A 5 5 0 0 1 36 45 H 12 A 5 5 0 0 1 7 40 V 8 A 5 5 0 0 1 12 3 Z';
const FOLD_PATH = 'M 29.5 3 V 11.5 A 3 3 0 0 0 32.5 14.5 H 41 Z';
</script>

<style scoped>
.file-type-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.file-type-icon__svg {
  display: block;
  overflow: visible;
  filter: drop-shadow(0 2px 2.5px var(--file-icon-shadow));
}

.file-type-icon--folder {
  --icon-bg-start: var(--file-icon-folder-bg-start);
  --icon-bg-end: var(--file-icon-folder-bg-end);
  --icon-rim: var(--file-icon-folder-rim);
}

.file-type-icon--search {
  --icon-bg-start: var(--file-icon-search-bg-start);
  --icon-bg-end: var(--file-icon-search-bg-end);
  --icon-rim: var(--file-icon-search-rim);
  --icon-accent: var(--file-icon-search-accent);
  --icon-glow-stop-opacity: var(--file-icon-glow-opacity);
}

.file-type-icon--partiql {
  --icon-bg-start: var(--file-icon-partiql-bg-start);
  --icon-bg-end: var(--file-icon-partiql-bg-end);
  --icon-rim: var(--file-icon-partiql-rim);
  --icon-accent: var(--file-icon-partiql-accent);
  --icon-glow-stop-opacity: var(--file-icon-glow-opacity);
}

.file-type-icon--mongo {
  --icon-bg-start: var(--file-icon-mongo-bg-start);
  --icon-bg-end: var(--file-icon-mongo-bg-end);
  --icon-rim: var(--file-icon-mongo-rim);
  --icon-accent: var(--file-icon-mongo-accent);
  --icon-glow-stop-opacity: var(--file-icon-glow-opacity);
}

.file-type-icon--unknown {
  --icon-bg-start: var(--file-icon-unknown-bg-start);
  --icon-bg-end: var(--file-icon-unknown-bg-end);
  --icon-rim: var(--file-icon-unknown-rim);
  --icon-accent: var(--file-icon-unknown-accent);
  --icon-glow-stop-opacity: 0.04;
}

.stop-bg-start {
  stop-color: var(--icon-bg-start);
}

.stop-bg-end {
  stop-color: var(--icon-bg-end);
}

.stop-specular-top {
  stop-color: var(--file-icon-specular-top);
}

.stop-folder-specular {
  stop-color: var(--file-icon-folder-specular);
}

.stop-rim {
  stop-color: var(--icon-rim);
}

.stop-rim-fade {
  stop-color: var(--icon-rim);
  stop-opacity: 0.35;
}

.stop-glow-center {
  stop-color: var(--icon-accent);
  stop-opacity: var(--icon-glow-stop-opacity);
}

.stop-glow-edge {
  stop-color: var(--icon-accent);
  stop-opacity: 0;
}

.stop-sheen-edge {
  stop-color: var(--file-icon-sheen);
  stop-opacity: 0;
}

.stop-sheen-mid {
  stop-color: var(--file-icon-sheen);
  stop-opacity: 1;
}

.folder-back {
  fill: var(--file-icon-folder-back);
  stroke: var(--icon-rim);
}

.doc-top-strip {
  fill: var(--file-icon-top-strip);
}

.doc-fold-shadow {
  fill: var(--file-icon-fold-shadow);
}

.doc-fold {
  fill: var(--file-icon-fold-fill);
  stroke: var(--icon-rim);
}

.doc-lines {
  stroke: var(--file-icon-line);
}

.unknown-lines {
  stroke: var(--file-icon-unknown-line);
}

.corner-badge {
  fill: var(--file-icon-badge-bg);
  stroke: var(--icon-rim);
}

.emblem-search-ring {
  stroke: var(--file-icon-search-accent);
  fill: var(--file-icon-search-accent);
}

.emblem-search-handle {
  stroke: var(--file-icon-search-accent);
}

.emblem-search-dot {
  fill: var(--file-icon-search-dot);
}

.emblem-partiql-cyl {
  stroke: var(--file-icon-partiql-accent);
}

.emblem-partiql-bolt {
  fill: var(--file-icon-partiql-bolt);
  stroke: var(--file-icon-partiql-bolt-edge);
}

.emblem-mongo-leaf {
  fill: var(--file-icon-mongo-accent);
}

.emblem-mongo-vein {
  stroke: var(--file-icon-mongo-vein);
}

.file-type-icon__glow {
  opacity: var(--file-glow-opacity, 0.72);
  transition: opacity 220ms ease;
}

.file-type-icon__sheen {
  opacity: var(--file-sheen-opacity, 0);
  transform: translate(var(--file-sheen-x, 0px), var(--file-sheen-y, 0px));
  transition:
    opacity 220ms ease,
    transform 120ms ease-out;
}

.file-type-icon:hover .file-type-icon__glow {
  opacity: 1;
}

.file-type-icon:hover .file-type-icon__sheen {
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .file-type-icon__glow,
  .file-type-icon__sheen {
    transition: none;
  }

  .file-type-icon__sheen {
    transform: none;
  }
}
</style>
