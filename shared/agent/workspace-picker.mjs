export const pickerPath = "/qingdan/workspace-picker";
export const webPickerPath = pickerPath + "/v2";
export function pickerPort(runnerId) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(runnerId))
    throw Error("设备编号无效，请重新读取设备。");
  return 30000 + (parseInt(runnerId.slice(-8), 16) % 16000);
}
