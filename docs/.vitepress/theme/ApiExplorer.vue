<script setup lang="ts">
import { onMounted, ref } from 'vue';
import spec from '../../develop/openapi.json';
import 'swagger-ui-dist/swagger-ui.css';

const el = ref<HTMLElement>();

onMounted(async () => {
  const { default: SwaggerUI } = await import('swagger-ui-dist/swagger-ui-es-bundle.js');
  SwaggerUI({
    domNode: el.value,
    spec,
    docExpansion: 'none',
    filter: true,
    // The services are not reachable from a browser, so there is nothing to try out.
    supportedSubmitMethods: [],
    defaultModelsExpandDepth: -1,
  });
});
</script>

<template>
  <div ref="el" class="api-explorer">Loading…</div>
</template>

<style>
.api-explorer .info,
.api-explorer .scheme-container {
  display: none;
}

.api-explorer .swagger-ui .wrapper {
  padding: 0;
}

/* Swagger UI only knows light colours. */
.dark .api-explorer .swagger-ui {
  filter: invert(0.9) hue-rotate(180deg);
}

.dark .api-explorer .swagger-ui .highlight-code,
.dark .api-explorer .swagger-ui .microlight {
  filter: invert(1) hue-rotate(180deg);
}
</style>
