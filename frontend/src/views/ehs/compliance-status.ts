export function complianceBadge(label: string) {
  const color = label === "Expired" ? "bg-red-100 text-red-700"
    : label === "Expiring Soon" ? "bg-orange-100 text-orange-700"
    : label === "Valid" ? "bg-green-100 text-green-700" : "bg-gray-200 text-gray-700";
  return { label, color };
}
