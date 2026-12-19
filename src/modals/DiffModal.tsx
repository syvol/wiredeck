//! Full-featured `<DiffView>` modal for YAML Spec Sync previews,
//! Contract Drift schema updates, Historical response comparison, and AI Benchmark diffs.

import { signal, Text, View } from "nsh";
import { Button, Dialog, DiffView } from "nsh/base";
import { diffModal } from "../state/store";

export function DiffModal() {
  const layout = signal<"split" | "unified">("split");

  return (
    <Dialog
      testID="diff-modal-dialog"
      open={diffModal().open}
      onOpenChange={(e) => {
        if (!e.open) diffModal.update((m) => ({ ...m, open: false }));
      }}
      backdropClass="bg-black/60 items-center justify-center p-6"
      class="w-[960px] max-w-[95%] h-[640px] max-h-[90%] bg-card border border-border rounded-lg shadow-2xl flex-col overflow-hidden"
    >
      <View class="px-4 py-2.5 border-b border-border bg-sidebar flex-row items-center justify-between">
        <View class="gap-0.5">
          <Text class="text-sm font-bold text-foreground">{diffModal().title}</Text>
          <Text class="text-[11px] font-mono text-muted-foreground">
            {diffModal().oldLabel}  ⇄  {diffModal().newLabel}
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <Button
            onPress={() => layout.update((l) => (l === "split" ? "unified" : "split"))}
            class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">
              {layout() === "split" ? "切换 Unified" : "切换 Split"}
            </Text>
          </Button>
          <If when={Boolean(diffModal().onConfirm)}>
            <Button
              testID="diff-confirm-btn"
              onPress={() => diffModal().onConfirm?.()}
              class="h-7 px-3 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {diffModal().confirmLabel || "确认应用"}
              </Text>
            </Button>
          </If>
          <Button
            onPress={() => diffModal.update((m) => ({ ...m, open: false }))}
            class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">关闭</Text>
          </Button>
        </View>
      </View>

      <DiffView
        oldValue={diffModal().oldValue}
        newValue={diffModal().newValue}
        language={diffModal().language || "yaml"}
        layout={layout()}
        expandAll={true}
        fontSize={12.5}
        lineHeight={19}
        class="flex-1 bg-card"
      />
    </Dialog>
  );
}
