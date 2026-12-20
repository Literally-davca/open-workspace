# OpenMind

OpenMind is the mind-map module. It is **off by default** (only Drive is
on); an admin enables it in Admin → Plugins / Modules (`mind`). The app
lives at `/mind`.

A map is a real `.openmind` file in Drive (JSON), so sharing, trash, quota,
encryption and version history are Drive's. Realtime state lives in
`ep_mind_maps` / `ep_mind_ops` / `ep_mind_presence`; every applied op is
written back to the Drive file. Anyone the file is shared with can edit
concurrently. Maps can be created from templates, and a branch can be
converted into OpenTasks tasks or a document.

The AI assistant can list maps (`list_mind_maps`) and read one as an
outline (`get_mind_map`); it cannot edit maps.
