// A response to the editor and reviewers. Each comment is numbered by its
// reviewer, so 1.2 is the second comment of Reviewer 1.
//
// Start each section with reviewer("Name", "prefix"), where the prefix is "E"
// for the editor and "1", "2", ... for reviewers. It resets the comment count.
// Quote each comment with comment[...]. To refer to it, add a label after the
// call: #comment[...] <rc-1-2>. Then #link(<rc-1-2>)[1.2] points to it.
// Reply with reply[...], and quote new manuscript text with quoted[...].

#let title = "{{title}}"
#let author = "{{author}}"
#let issued = datetime.today().display("[month repr:long] [day], [year]")

#let navy = rgb("#1F4E79")

#set document(title: "Response to reviewers: " + title, author: author)
#set page(
  paper: "a4",
  margin: 2.2cm,
  numbering: "1",
)
#set text(font: "Libertinus Serif", size: 11pt, lang: "en")
#set par(justify: true, leading: 0.65em, spacing: 0.9em)

// The reviewer prefix and the comment count within that reviewer.
#let reviewer-prefix = state("reviewer-prefix", "E")
#let comment-count = counter("comment-count")

// A reviewer section: a heading that resets the count.
#let reviewer(name, prefix) = {
  v(0.8em)
  heading(level: 1, numbering: none)[#name]
  reviewer-prefix.update(prefix)
  comment-count.update(0)
}

// A numbered, quoted comment from a reviewer or the editor.
#let comment(body) = block(
  width: 100%,
  fill: navy.lighten(94%),
  stroke: (left: 2.5pt + navy),
  inset: (x: 10pt, y: 8pt),
  radius: 2pt,
)[
  #comment-count.step()
  #context {
    let number = reviewer-prefix.get() + "." + str(comment-count.get().first())
    text(weight: "bold", fill: navy)[Comment #number.]
  }
  #body
]

// The author's answer. It is plain text, so it stands apart from the comment.
#let reply(body) = block(width: 100%, above: 0.6em)[
  #text(weight: "bold")[Reply.] #body
]

// New or changed manuscript text, with its location in the body.
#let quoted(body) = block(
  width: 100%,
  inset: (left: 10pt, y: 2pt),
  stroke: (left: 1.5pt + luma(150)),
)[
  #text(fill: luma(60))[#body]
]

#align(center)[
  #text(size: 10pt, fill: luma(90))[Manuscript 2027-0142]
  #v(0.5em)
  #text(size: 20pt, weight: "bold")[Response to reviewers]
  #v(0.3em)
  #text(size: 11pt)[#title]
  #v(0.2em)
  #text(size: 11pt)[#author | #issued]
]

#v(0.8em)

Dear Editor and Reviewers,

Thank you for the careful reading of our manuscript and for the constructive comments. We have revised the paper along the lines you suggested. The main changes are:

+ We state the identification assumptions explicitly and discuss noncompliance (Section 3).
+ We add a design with heterogeneous treatment effects to the simulation (Section 4).
+ We report the number of replications, the Monte Carlo error and a data and code availability statement (Sections 4 and 5).

Each comment below is quoted in a box and numbered so that it can be found. Our reply follows it. Text that we added to the manuscript is shown in a grey bar, with its location.

#reviewer("Editor", "E")

#comment[
  "The authors should state where the replication code and data can be obtained. Please add a data and code availability statement."
] <rc-E-1>

#reply[
  We agree. We have added a data and code availability statement at the end of Section 5, page 11. It gives the archive address and the commands needed to rerun the simulation and to rebuild the tables.
]

#quoted[
  *New text, Section 5, page 11:* "Replication code for all tables and figures is available in a public archive. The archive includes the commands that rerun the simulation."
]

#reviewer("Reviewer 1", "1")

#comment[
  "The identification result in Section 3 assumes that the error term is independent of treatment. What happens when some assigned units do not take the treatment? A short discussion would help readers."
] <rc-1-1>

#reply[
  We agree that this needs to be explicit. Section 3, page 7 now states that, with noncompliance, the difference in means identifies the intention-to-treat effect rather than the effect on compliers.
]

#quoted[
  *New text, Section 3, page 7:* "Under random assignment, the intention-to-treat effect is identified even when some units do not take up treatment."
]

#comment[
  "The bootstrap intervals in Table 2 look too narrow for a sample of 250 units. Please check them."
] <rc-1-2>

#reply[
  We thank the reviewer for checking. We respectfully disagree that the intervals are too narrow. With 250 units and a residual standard deviation near one, the standard error of the difference in means is about 0.13, which matches the width reported in Table 2. We have added this calculation to Section 4, page 9, so that readers can verify it.
]

#comment[
  "The coverage results in Section 4 do not say how many replications were run. Please report this and the Monte Carlo error."
] <rc-1-3>

#reply[
  We ran 2,000 replications per design. Section 4, page 9 now reports this and the Monte Carlo standard error of each coverage rate, which is about 0.5 percentage points. The third design, described in our reply to comment #link(<rc-2-1>)[2.1], uses the same number of replications.
]

#reviewer("Reviewer 2", "2")

#comment[
  "The simulation uses one data-generating process. Please add a case with heterogeneous treatment effects, where regression adjustment may behave differently."
] <rc-2-1>

#reply[
  We added a third design in which the effect depends on a binary covariate. Section 4.1, page 8 describes it, and Table 3 reports bias and coverage for all three designs.
]

#quoted[
  *New text, Section 4.1, page 8:* "A third design lets the treatment effect vary with a binary covariate, so that the average effect and the subgroup effects differ."
]

#comment[
  "The paper cites only two studies on covariate adjustment. Please discuss the estimator of Lin (2013) and how it differs from regression adjustment without a treatment interaction."
] <rc-2-2>

#reply[
  We now discuss this estimator in Section 2, page 3. We explain that it differs from our specification only through the interaction terms, and we cite the two additional studies the reviewer suggested.
]

#quoted[
  *New text, Section 2, page 3:* "Lin (2013) proposes a regression estimator that interacts treatment with centred covariates."
]

#v(1.2em)

Sincerely,

#author
