// Experiment Comparison -> Sweeps (`/compare/sweeps`): the workspace's recent sweeps, each opening
// its result matrix. New sweeps are defined in the Simulation Workbench (`/sim/sweep`).

import { Link } from "react-router-dom";

import { paths } from "../../shell/paths";
import { Workspace } from "../../shell/Workspace";
import { CompareTabs } from "../experiments/CompareTabs";
import { RecentSweeps } from "./SweepList";
import "./grid.css";

export default function SweepsPage() {
  return (
    <Workspace toolbar={<CompareTabs />} scroll ownHeading>
      <div className="grd-page">
        <header className="grd-hero">
          <p className="grd-eyebrow">Compare runs</p>
          <h1 className="grd-title">Sweeps</h1>
          <p className="grd-hero-lede">
            A sweep re-runs one simulation many times with different settings. Open one to see which settings changed the result.
          </p>
          <div className="grd-actions">
            <Link to={paths.sweepForm()} className="btn btn-primary grd-cta">
              Start a sweep
            </Link>
          </div>
        </header>
        <RecentSweeps />
      </div>
    </Workspace>
  );
}
