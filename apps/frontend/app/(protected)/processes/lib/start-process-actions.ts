import { getPlatformTranslator } from "@/lib/platform-translations"

export const getNoSchemaStartActionLabels = (
  totalFields: number,
  t = getPlatformTranslator({}),
) => {
  if (totalFields === 0) {
    return {
      cancelLabel: t("Cancel"),
      submitLabel: t("Start"),
    }
  }

  return {
    cancelLabel: t("Discard"),
    submitLabel: t("Start"),
  }
}
