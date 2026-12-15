import { Schema } from "effect"
import {
  DataClass,
  Sensitivity,
  defineDataClass,
} from "processfocus/classification"
import { NumberField, TextArea, TextField } from "processfocus/forms"

export const SchoolDataClass = {
  StudentNumber: defineDataClass({
    id: "school.student-number",
    extends: DataClass.PersonalIdentifier,
    sensitivity: Sensitivity.Personal,
  }),
  YearLevel: defineDataClass({
    id: "school.year-level",
    extends: DataClass.Category,
    sensitivity: Sensitivity.Internal,
  }),
  LearningNeeds: defineDataClass({
    id: "school.learning-needs",
    extends: DataClass.HealthInformation,
    sensitivity: Sensitivity.Sensitive,
  }),
}

export const enrolmentForm = Schema.Struct({
  studentNumber: TextField({ classification: SchoolDataClass.StudentNumber }),
  yearLevel: NumberField({ classification: SchoolDataClass.YearLevel }),
  learningNeeds: Schema.optional(
    TextArea({ classification: SchoolDataClass.LearningNeeds }),
  ),
})
