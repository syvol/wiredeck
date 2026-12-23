//! Full-featured `<DiffView>` modal for YAML Spec Sync previews,
//! Contract Drift schema updates, Historical response comparison, and AI Benchmark diffs.

import { signal, Text, View } from "nsh";
import { Button, Dialog, DiffView } from "nsh/base";
import { tr } from "../i18n";
import { diffModal } from "../state/store";

export function DiffModal() {
  const layout = signal<"split" | "unified">("split");

  return (
    <Dialog
      open={diffModal().open}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) diffModal.update((m) => ({ ...m, open: false }));
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="diff-modal-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[960px] max-w-[92%] h-[620px] max-h-[82%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
      <View class="px-4 py-2.5 border-b border-border bg-sidebar flex-row items-center justify-between gap-3">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-bold text-foreground line-clamp-1">{diffModal().title}</Text>
          <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
            {diffModal().oldLabel}  ⇄  {diffModal().newLabel}
          </Text>
        </View>
        <View class="flex-row items-center gap-2 shrink-0">
          <Button
            onPress={() => layout.update((l) => (l === "split" ? "unified" : "split"))}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">
              {layout() === "split"
                ? tr("切换 Unified", "Switch to Unified")
                : tr("切换 Split", "Switch to Split")}
            </Text>
          </Button>
          <If when={Boolean(diffModal().onConfirm)}>
            <Button
              testID="diff-confirm-btn"
              onPress={() => diffModal().onConfirm?.()}
              class="h-7 px-3 rounded bg-primary items-center justify-center shrink-0"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {diffModal().confirmLabel || tr("确认应用", "Confirm & Apply")}
              </Text>
            </Button>
          </If>
          <Button
            testID="diff-close-btn"
            onPress={() => diffModal.update((m) => ({ ...m, open: false }))}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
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
      </View>
    </Dialog>
  );
}
