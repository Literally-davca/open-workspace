# OpenAutomate and App Script

OpenAutomate is the automation module. It is **off by default** (only
Drive is on); an admin enables it in Admin → Plugins / Modules
(`automate`). The app lives at `/automate`.

A flow has a trigger (manual, schedule, webhook, app event) and steps
across mail, Drive, forms, calendar, tasks and Chat, with approval steps
that pause the flow until a person approves. Flows can be shared
read-only; shared viewers see the shape, not parameter values.

**App Script** is the `code` step inside a flow (there is no separate
OpenScript app): JavaScript running in a sandbox as the flow owner, with
time/size limits and no server access. A flow can be drafted from a
natural-language description ("Describe a flow to the AI"); the draft is
only saved after the user reviews it and presses Save flow.

The AI assistant can list flows (`list_automate_flows`) and read one
(`get_automate_flow`, step types only — no parameter values, App Script
source or webhook tokens) and can draft flows/App Script code in words;
creating, enabling and running flows stays in the editor.
