# Response to reviewers

**Manuscript 2027-0142**

{{title}}

Authors: {{author}}

Date: INSERT DATE HERE

Dear Editor and Reviewers,

Thank you for the careful reading of our manuscript and for the constructive comments. We have revised the paper along the lines you suggested. The main changes are:

1. We state the identification assumptions explicitly and discuss noncompliance (Section 3).
2. We add a design with heterogeneous treatment effects to the simulation (Section 4).
3. We report the number of replications, the Monte Carlo error and a data and code availability statement (Sections 4 and 5).

Each comment below is quoted and numbered so that it can be found. Our reply follows it. Text that we added to the manuscript is shown in a separate quote, with its location.

## Editor

> **E.1.** "The authors should state where the replication code and data can be obtained. Please add a data and code availability statement."

**Reply.** We agree. We have added a data and code availability statement at the end of Section 5, page 11. It gives the archive address and the commands needed to rerun the simulation and to rebuild the tables.

> *New text, Section 5, page 11:* "Replication code for all tables and figures is available in a public archive. The archive includes the commands that rerun the simulation."

## Reviewer 1

> **1.1.** "The identification result in Section 3 assumes that the error term is independent of treatment. What happens when some assigned units do not take the treatment? A short discussion would help readers."

**Reply.** We agree that this needs to be explicit. Section 3, page 7 now states that, with noncompliance, the difference in means identifies the intention-to-treat effect rather than the effect on compliers.

> *New text, Section 3, page 7:* "Under random assignment, the intention-to-treat effect is identified even when some units do not take up treatment."

> **1.2.** "The bootstrap intervals in Table 2 look too narrow for a sample of 250 units. Please check them."

**Reply.** We thank the reviewer for checking. We respectfully disagree that the intervals are too narrow. With 250 units and a residual standard deviation near one, the standard error of the difference in means is about 0.13, which matches the width reported in Table 2. We have added this calculation to Section 4, page 9, so that readers can verify it.

> **1.3.** "The coverage results in Section 4 do not say how many replications were run. Please report this and the Monte Carlo error."

**Reply.** We ran 2,000 replications per design. Section 4, page 9 now reports this and the Monte Carlo standard error of each coverage rate, which is about 0.5 percentage points. The third design, described in our reply to comment 2.1, uses the same number of replications.

## Reviewer 2

> **2.1.** "The simulation uses one data-generating process. Please add a case with heterogeneous treatment effects, where regression adjustment may behave differently."

**Reply.** We added a third design in which the effect depends on a binary covariate. Section 4.1, page 8 describes it, and Table 3 reports bias and coverage for all three designs.

> *New text, Section 4.1, page 8:* "A third design lets the treatment effect vary with a binary covariate, so that the average effect and the subgroup effects differ."

> **2.2.** "The paper cites only two studies on covariate adjustment. Please discuss the estimator of Lin (2013) and how it differs from regression adjustment without a treatment interaction."

**Reply.** We now discuss this estimator in Section 2, page 3. We explain that it differs from our specification only through the interaction terms, and we cite the two additional studies the reviewer suggested.

> *New text, Section 2, page 3:* "Lin (2013) proposes a regression estimator that interacts treatment with centred covariates."

Sincerely,

{{author}}
