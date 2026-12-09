// In the OLD shared system a "Let's Run" event was recognised by its title.
// This backend has its OWN database, so EVERY event here is a run event and no
// title filter is needed. The helpers are kept (as no-ops) so the run code that
// was moved over stays unchanged.
const RUN_EVENT_TITLE = /.*/;

const isRunEventTitle = () => true;
const notRunEvent = () => ({});
const onlyRunEvent = () => ({});

module.exports = { RUN_EVENT_TITLE, isRunEventTitle, notRunEvent, onlyRunEvent };
