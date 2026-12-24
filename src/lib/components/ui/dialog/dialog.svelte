<script lang="ts">
	import { Dialog as DialogPrimitive } from "bits-ui";
	import { set_dialog_open } from "./dialog_layer";

	let { open = $bindable(false), ...restProps }: DialogPrimitive.RootProps = $props();

	set_dialog_open(() => open);
</script>

<DialogPrimitive.Root bind:open {...restProps} />
