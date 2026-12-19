// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { DataClass, classifiedAs } from "@pf/form-schema"

export const sendWelcomePackForm = ES.Struct({
  first_name: ES.String.pipe(classifiedAs(DataClass.FirstName)),
  last_name: ES.String.pipe(classifiedAs(DataClass.LastName)),
  start_date: ES.DateTimeUtcFromString.pipe(classifiedAs(DataClass.FreeText)),
})

export const backgroundCheckForm = ES.Struct({})

export const createAccountForm = ES.Struct({})

export const provisionLaptopForm = ES.Struct({})

export const assignDeskForm = ES.Struct({})

export const assignIDBadgeForm = ES.Struct({})

export const onboardingChecklistForm = ES.Struct({})

export const orientationSessionForm = ES.Struct({})

export const provideLaptopAndBadgeForm = ES.Struct({})

export const review306090DayPlanForm = ES.Struct({})

export const complianceTrainingForm = ES.Struct({})

export const day30CheckInForm = ES.Struct({})

export const formalPerformanceReviewForm = ES.Struct({
  passed: ES.Boolean.pipe(classifiedAs(DataClass.Category)),
})

export const passedForm = ES.Struct({})

export const probationFailedForm = ES.Struct({
  // TODO: needs to become one selection, starts separate process
  start_offboarding: ES.Boolean.pipe(classifiedAs(DataClass.Category)),
  start_improvement_process: ES.Boolean.pipe(classifiedAs(DataClass.Category)),
})
