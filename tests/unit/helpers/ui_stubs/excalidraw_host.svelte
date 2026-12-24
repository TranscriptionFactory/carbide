<script lang="ts">
  import type { ExcalidrawScene } from "$lib/features/canvas";

  let { scene }: { scene: ExcalidrawScene } = $props();

  export const get_scene = () => Promise.resolve(scene);
  export const export_svg = () => Promise.resolve("");
</script>
