import { Buffer } from "buffer";
import { cleanup, Picker, signal, Text } from "nsh";
import { Button } from "nsh/base";
import { tr } from "../i18n";
import { notify, workspaceKey } from "../state/store";

export interface FileValue {
  name: string;
  type: string;
  size: number;
  base64: string;
}

// Only read bytes from an explicit system picker selection. The payload stays
// portable across machines and never resolves paths found in imported projects.
export function FileButton(props: { id?: string; file?: FileValue; inline?: boolean; onPick: (value: FileValue) => void }) {
  const compact = signal(false);
  let mounted = true;
  cleanup(() => { mounted = false; });
  const pick = async () => {
    const workspace = workspaceKey();
    try {
      const [picked] = await Picker.pickFiles({ multiple: false });
      if (!picked || !mounted) return;
      if (!picked.file) throw new Error(tr("所选文件过大，无法读取", "Selected file is too large to read"));
      const base64 = Buffer.from(await picked.file.arrayBuffer()).toString("base64");
      if (!mounted || workspace !== workspaceKey()) return;
      props.onPick({ name: picked.name, type: picked.type, size: picked.size, base64 });
    } catch (err) {
      notify(tr(`选择文件失败 · ${String(err)}`, `Failed to pick file · ${String(err)}`), "error");
    }
  };
  return (
    <Button
      testID={props.id}
      onLayout={(e) => compact.set(!!props.inline && e.bounds.size.width < 210)}
      onPress={() => void pick()}
      class={props.inline
        ? "flex-1 min-w-0 h-7 px-2 flex-row gap-1.5 items-center rounded border border-border bg-background hover:bg-accent"
        : "h-7 px-2.5 flex-row gap-2 items-center rounded-md border border-input bg-card hover:bg-accent"}
    >
      <Text class="text-xs text-primary font-medium shrink-0">
        {props.file?.name
          ? compact() ? tr("更换", "Replace") : tr("更换文件", "Replace File")
          : tr("选择文件", "Choose File")}
      </Text>
      <If when={props.file?.name}>
        <Text class="text-xs text-foreground min-w-0 shrink line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
          {props.file?.name}
        </Text>
        <If when={!compact()}>
          <Text class="text-[11px] text-muted-foreground shrink-0">{props.file?.size} B</Text>
        </If>
      </If>
    </Button>
  );
}
