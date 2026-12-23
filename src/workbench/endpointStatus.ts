import type { EndpointStatus } from "wiredeck-native";
import { tr } from "../i18n";

export function endpointStatusOptions() {
  return [
    { value: "designing", title: tr("设计中", "Designing") },
    { value: "developing", title: tr("开发中", "Developing") },
    { value: "released", title: tr("已发布", "Released") },
    { value: "deprecated", title: tr("已废弃", "Deprecated") },
  ] satisfies { value: EndpointStatus; title: string }[];
}
