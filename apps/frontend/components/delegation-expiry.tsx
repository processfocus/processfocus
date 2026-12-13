import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog"
import { DropdownMenuItem } from "./ui/dropdown-menu"
import { usePlatformTranslator } from "@/components/platform-locale-context"

export function DelegationExpiryMenuItem({ expiresAt }: { expiresAt: number }) {
  const t = usePlatformTranslator()
  return (
    <Dialog>
      <DialogTrigger asChild>
        <DropdownMenuItem onSelect={(event) => event.preventDefault()}>
          {t("Access expiry")}
        </DropdownMenuItem>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>{t("Access expiry")}</DialogTitle>
        <DelegationExpiry expiresAt={expiresAt} />
      </DialogContent>
    </Dialog>
  )
}

export function DelegationExpiry({ expiresAt }: { expiresAt: number }) {
  const t = usePlatformTranslator()
  return (
    <p>
      {t("Expires")}{" "}
      <DateTimeDisplay
        kind="timestamp"
        value={expiresAt}
        initialMode="browser-local"
      />
    </p>
  )
}
