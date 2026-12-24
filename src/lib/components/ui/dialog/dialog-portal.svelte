<script lang="ts">
	import { Dialog as DialogPrimitive } from "bits-ui";
	import { get_dialog_open } from "./dialog_layer";

	let { ...restProps }: DialogPrimitive.PortalProps = $props();

	const get_open = get_dialog_open();
	const is_open = $derived(get_open());
	let open_count = 0;
	const layer = $derived(is_open ? ++open_count : open_count);
</script>

<!-- All dialogs have the same z-index, and the portal goes to the end of the
page when it mounts. A new portal for each opening puts the last opened dialog
on top, where bits-ui sends the focus and Escape. -->
{#key layer}
	<DialogPrimitive.Portal {...restProps} />
{/key}
