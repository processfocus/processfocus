"use client"

import { createContext } from "react"
import type { PlatformLocales } from "@/lib/platform-translations"

export const PlatformLocaleContext = createContext<PlatformLocales>({})
